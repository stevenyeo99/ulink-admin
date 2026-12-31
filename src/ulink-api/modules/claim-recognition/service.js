const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const Ajv = require('ajv');
const { sequelize, Case, EmailThread, EmailMessage, EmailAttachment, CaseEvent } = require('../../db/models');
const config = require('../../config');
const { getStorageAdapter } = require('../../storage');
const { getEnabledRoutes } = require('./routeCatalog');
const { preparePageImages } = require('./rasterize');
const { transcribePage, synthesizeJson, DocumentsTooLongError } = require('./llmClient');
const { extractLinkedDocumentUrls, fetchLinkedDocument } = require('./linkedDocuments');
const { queueDedupedTask } = require('../shared/emailTaskQueue');
const { gatherAttachments } = require('../shared/gatherAttachments');
const { datePathSegments } = require('../shared/datePathSegments');
const { forCase, promptOf } = require('../llm-calls/log');
const { pastCorrectionNotes } = require('../ai-feedback/memory');
const { readDoctorFollowUp } = require('./doctorFollowUp');
const { burmeseOcrText } = require('./burmeseOcr');
const { turnedReading, ORIENTATION_PROMPT } = require('./sidewaysPage');
const { checkNoteText } = require('./noteText');
const { readCriticalPhoto, criticalPhotoOn, criticalReading, criticalReadings, withoutCriticalReadings, safeCriticalReadings, criticalReadingsForPages, noteReadings, withCriticalReadings, CRITICAL_PHOTO_PROMPT, CRITICAL_GUIDANCE } = require('./criticalPhotoReading');
const { readPageDates, pageDatesOn, datesReading, datesByPage, datesLike, recordDateDoubt, toIsoDate, PAGE_DATES_PROMPT } = require('./pageDates');
const { MEDICAL_KINDS } = require('../document-checking/checklist');
const { mergeReading, keepDecided } = require('./replyMerge');
const { hasBurmese } = require('../ias-claim-preparation/medicalTranslation');
const { failedCodes } = require('../ai-feedback/corrections');
const logger = require('../../utils/logger');

const BLOCK_NAME = 'claim-recognition';
const ajv = new Ajv({ allErrors: true });

const TRANSCRIBE_INSTRUCTION = fs.readFileSync(path.join(__dirname, 'prompts', 'transcribe-page.md'), 'utf8');
const ROUTE_DECISION_PROMPT = fs.readFileSync(path.join(__dirname, 'prompts', 'route-decision.md'), 'utf8');
const EXTRACT_FIELDS_PROMPT = fs.readFileSync(path.join(__dirname, 'prompts', 'extract-fields.md'), 'utf8');
// Given before the page transcripts when only a reply's new pages are read (readReplyPages).
const REPLY_PAGES_NOTE = fs.readFileSync(path.join(__dirname, 'prompts', 'reply-pages.md'), 'utf8');
const MEDICAL_RECORD_FALLBACK_PROMPT = fs.readFileSync(path.join(__dirname, 'prompts', 'medical-record-fallback.md'), 'utf8');

// The AYA Sompo eclaim template's own fixed label text for this section — verified present
// verbatim in real sample data both as "Medical Record Photos" (a heading directly above an
// embedded photo — complete/1, complete/2) and as "Medical Records" (a field label pointing
// at an external link instead — incomplete/jd2). Matches both; see
// findMedicalRecordFallbackChunk below for how the two are told apart.
const MEDICAL_RECORD_HEADING_PATTERN = /medical\s+records?(?:\s+photos)?/i;

// A linked-document chunk looks like "[linked from <filename> - <url> - page N]\n...".
const LINKED_CHUNK_PATTERN = /^\[linked from (.+?) - https?:\/\//;
// The chunk of a linked document that could not be fetched.
const LINKED_DOCUMENT_MISSING = '[linked document, referenced from';
// A top-level attachment page chunk looks like "[<filename> - page N]\n...". Checked only
// after LINKED_CHUNK_PATTERN fails to match, since a linked chunk's own label also contains
// " - page N]" further along and would otherwise be misread as an "own page" chunk.
const OWN_PAGE_CHUNK_PATTERN = /^\[(.+?) - page \d+\]/;

const MEDICAL_RECORD_FALLBACK_SCHEMA = {
  type: 'object',
  required: ['present', 'legible', 'patient_name', 'doctor_name', 'hospital_or_clinic_name', 'date', 'diagnosis_or_treatment', 'presence_confidence', 'presence_reason'],
  properties: {
    present: { type: 'boolean' },
    legible: { type: ['boolean', 'null'] },
    patient_name: { type: ['string', 'null'] },
    doctor_name: { type: ['string', 'null'] },
    hospital_or_clinic_name: { type: ['string', 'null'] },
    date: { type: ['string', 'null'] },
    diagnosis_or_treatment: { type: ['string', 'null'] },
    presence_confidence: { type: 'number' },
    presence_reason: { type: ['string', 'null'] },
  },
};

async function logEvent(transaction, { caseId, prevStatus = null, newStatus, reasonCode = null, message = null }) {
  await CaseEvent.create({ caseId, blockName: BLOCK_NAME, prevStatus, newStatus, reasonCode, message }, { transaction });
}

async function transcribePages(buffer, filename, label) {
  const { pages, cleanup } = await preparePageImages(buffer, filename, label);
  try {
    const pageTexts = [];
    for (const page of pages) {
      const imageBuffer = await fs.promises.readFile(page.filePath);
      // Side by side: the page reading, the sideways check (sidewaysPage.js — a document photographed sideways, read
      // again upright) and the dates on a photo at its full size (pageDates.js).
      const [text, turned, dates] = await Promise.all([
        transcribePage({ imageBuffer, instruction: TRANSCRIBE_INSTRUCTION }),
        turnedReading(page, imageBuffer, TRANSCRIBE_INSTRUCTION),
        readPageDates(page),
      ]);
      // Typed Burmese: Tesseract's reading (burmeseOcr.js).
      const ocr = hasBurmese(text) ? await burmeseOcrText(page) : null;
      // turned / ocr / dates are kept apart from the page text: only the extraction gets them (pushPage → extraReadings), so the
      // backstops that search the page text (account number, date of birth) and the other prompts see no change.
      const critical = criticalPhotoOn() ? await readCriticalPhoto(page, turned) : null;
      pageTexts.push({ pageNumber: page.pageNumber, text, turned, ocr, dates, ...(criticalPhotoOn() ? { critical } : {}) });
    }
    return pageTexts;
  } finally {
    await cleanup();
  }
}

// The reading of a stored document, kept beside it as JSON (Freshdesk feedback 2026-12-28, Phase 4): after a customer's
// reply only the new documents go to the AI. Kept per document content, page prompts and vision model, so a changed
// prompt or model reads the pages again.
// ponytail: the raster DPI and the OCR tools are not in the version; add them if one changes.
const pagesVersion = (buffer) => [
  crypto.createHash('sha256').update(buffer).digest('hex'),
  ...[TRANSCRIBE_INSTRUCTION, ORIENTATION_PROMPT, ...(pageDatesOn() ? [PAGE_DATES_PROMPT] : [])].map((prompt) => promptOf(prompt).promptVersion),
  config.llm.visionModel,
  ...(criticalPhotoOn() ? ['critical-photo-v1', promptOf(CRITICAL_PHOTO_PROMPT).promptVersion, config.claimRecognition.rasterDpi, config.claimRecognition.maxTokensPerPage] : []),
].join('|');

/**
 * transcribePages for a stored document. reuse: take the pages saved by an earlier reading of the case. Off for a first
 * reading and after a reset, so a person can still have a misread page read again.
 */
async function readStoredPages(storage, { storageRef, filename, label }, { reuse = false } = {}) {
  const buffer = await storage.get(storageRef);
  const version = pagesVersion(buffer);
  const savedRef = `${storageRef}.pages.json`;
  if (reuse) {
    // No saved reading (an older case), or a broken file: the pages are read.
    const saved = await storage.get(savedRef).then((bytes) => JSON.parse(bytes.toString('utf8'))).catch(() => null);
    if (saved?.version === version && Array.isArray(saved.pages)
      && !saved.pages.some((page) => page.dates === false || (criticalPhotoOn() && page.critical === false))) return saved.pages; // false: the dates on a photo were not read
  }
  const pages = await transcribePages(buffer, filename, label);
  await storage.put(savedRef, Buffer.from(JSON.stringify({ version, pages })))
    .catch((error) => logger.warn('Page reading not saved; the next reading reads the pages again', { storageRef, error: error.message }));
  return pages;
}

/**
 * A generated claim PDF sometimes references a supporting photo by URL instead of
 * embedding it (verified against real sample data — incomplete/jd1/1 and incomplete/jd2,
 * both real cases where a human reviewer clicked through and found the linked document
 * fine; without this, the pipeline would wrongly treat it as absent and flag "No Medical
 * Report(s)"/"Missing voucher(s)"). Only config.linkedDocuments.allowedHosts are ever
 * fetched. A document already fetched for this attachment (e.g. a retried run) is reused
 * from storage rather than fetched and stored again.
 */
// One page's chunk, "[<label> - page N]\n<text>"; its extra readings (the upright reading of a sideways photo, the
// Burmese OCR, the dates on the photo) under the same label, in extraReadings — for the extraction only (extract-fields.md).
function pushPage(chunks, extraReadings, label, page) {
  const name = `[${label} - page ${page.pageNumber}]`;
  chunks.push(`${name}\n${page.text}`);
  if (page.turned) extraReadings.push(`${name} The photo on this page, turned ${page.turned.direction} so it reads normally:\n${page.turned.text}`);
  if (page.ocr) extraReadings.push(`${name} Burmese OCR text (typed Burmese lines, each with the line before it):\n${page.ocr}`);
  if (page.dates) extraReadings.push(datesReading(name, page.dates));
  if (criticalPhotoOn() && Array.isArray(page.critical) && page.critical.length) extraReadings.push(criticalReading(name, page.critical));
}

async function transcribeLinkedDocuments(attachment, pdfBuffer, storage, extraReadings = [], options = {}) {
  const ext = path.extname(attachment.originalFilename || '').toLowerCase();
  if (ext !== '.pdf') return []; // only generated claim PDFs carry this kind of link

  const urls = await extractLinkedDocumentUrls(pdfBuffer, config.linkedDocuments.allowedHosts);
  const pageTexts = [];

  for (const url of urls) {
    let linkedAttachment = await EmailAttachment.findOne({ where: { parentAttachmentId: attachment.id, sourceUrl: url } });

    if (!linkedAttachment) {
      let fetched;
      try {
        fetched = await fetchLinkedDocument(url, {
          timeoutMs: config.linkedDocuments.timeoutMs,
          maxBytes: config.linkedDocuments.maxBytes,
        });
      } catch (error) {
        pageTexts.push(
          `${LINKED_DOCUMENT_MISSING} ${attachment.originalFilename || 'attachment'}: ${url}]\n` +
            `COULD NOT BE RETRIEVED (${error.message}) — treat this the same as any other document that could ` +
            'not be read: its content is unknown, not confirmed absent.'
        );
        continue;
      }

      // Under the day it is stored (yyyy/MM/dd, UTC, like every stored file).
      const key = `${datePathSegments(new Date())}/linked/${attachment.id}/${Buffer.from(url).toString('base64url')}${fetched.ext}`;
      const { storageRef } = await storage.put(key, fetched.buffer);
      linkedAttachment = await EmailAttachment.create({
        messageId: attachment.messageId,
        storageRef,
        originalFilename: `linked${fetched.ext}`,
        contentType: fetched.contentType,
        sizeBytes: fetched.buffer.length,
        sourceUrl: url,
        parentAttachmentId: attachment.id,
      });
    }

    const pages = await readStoredPages(storage, { storageRef: linkedAttachment.storageRef, filename: linkedAttachment.originalFilename, label: linkedAttachment.id }, options);
    for (const page of pages) pushPage(pageTexts, extraReadings, `linked from ${attachment.originalFilename || 'attachment'} - ${url}`, page);
  }

  return pageTexts;
}

async function transcribeAttachment(attachment, storage, extraReadings = [], options = {}) {
  const buffer = await storage.get(attachment.storageRef);
  const pages = await readStoredPages(storage, { storageRef: attachment.storageRef, filename: attachment.originalFilename, label: attachment.id }, options);
  const pageTexts = [];
  for (const page of pages) pushPage(pageTexts, extraReadings, attachment.originalFilename || 'attachment', page);
  pageTexts.push(...(await transcribeLinkedDocuments(attachment, buffer, storage, extraReadings, options)));
  return pageTexts;
}

// This claim form template's own fixed field label, followed by an already-ISO-formatted
// (year-first) date — e.g. "Claimant Date of Birth: 1999-12-07". Deliberately only matches
// this exact, unambiguous shape (a literal 4-digit year first) — nothing to interpret, so
// nothing for normalizeClaimantDob below to get wrong either.
const CLAIMANT_DOB_LABEL_PATTERN = /Claimant Date of Birth:?\s*(\d{4}-\d{2}-\d{2})/i;

/**
 * Deterministic backstop, same reasoning as the others above: verified against real data
 * (2026-08-26, demo/complete/2, Hsu Myat Pyae) that the synthesis call can transpose an
 * already-unambiguous year-first date ("1999-12-07" -> "1999-07-12") purely while copying it
 * into the structured output — confirmed by isolating the vision transcription step on its
 * own, which reads this field correctly every time; the error is introduced only in
 * synthesis, not OCR. A prompt instruction telling it not to do this did not reliably stop
 * it (verified: still wrong on 2 consecutive re-runs after adding one). Since the raw page
 * transcript already has the field labeled and in its final target format verbatim, this
 * requires no interpretation at all — just prefer the transcript's own literal value over
 * whatever the synthesis call produced when they disagree.
 */
// Doubt marks (SYSTEM_4 E3b, transcribe-page.md) are dropped before matching — the best reading of a year-first date
// still beats a transposed one; the field evidence then says the date came from the form.
function normalizeClaimantDob(fields, transcriptChunks) {
  const match = transcriptChunks.join('\n').replace(/\[\?\]/g, '').match(CLAIMANT_DOB_LABEL_PATTERN);
  if (!match) return fields;

  const transcriptDob = match[1];
  if (fields.claimant?.claimant_dob === transcriptDob) return fields;

  return replaceEvidence(
    { ...fields, claimant: { ...fields.claimant, claimant_dob: transcriptDob } },
    'claimant.claimant_dob',
    { confidence: 0.9, reason: "Taken from the claim form's year-first date of birth (corrected by rule)", page: null }
  );
}

// The AI answers field_evidence as one fixed key per field (null when it left the field null — an object can't repeat a
// key, so the answer can't loop: E3 check 2026-10-15); everything else reads it as [{ field, confidence, reason, page }].
// Evidence for a field whose value is null is dropped (the model may describe a field it left empty — that is not an
// unsure value). An answer already in list form (a route schema before migration 20261015150000) is kept as it is.
function fieldEvidenceList(parsed) {
  const evidence = parsed?.field_evidence;
  if (!evidence || Array.isArray(evidence) || typeof evidence !== 'object') return parsed;
  const valueAt = (path) => path.split('.').reduce((o, key) => (o == null ? o : o[key]), parsed);
  return {
    ...parsed,
    field_evidence: Object.entries(evidence)
      .filter(([field, e]) => e && typeof e === 'object' && valueAt(field) != null)
      .map(([field, e]) => ({ field, ...e })),
  };
}

// A confidence outside 0–1 (e.g. 95 meant as a percentage) becomes null — "not recorded" — so a bad score on the
// evidence never fails the whole claim's schema check. Guessing 95 → 0.95 would be inventing a number. field_evidence
// may be the keyed answer or the list (same fix for each value). Same for each document_list entry.
function dropOutOfRangeEvidence(parsed) {
  const inRange = (v) => (typeof v === 'number' && v >= 0 && v <= 1 ? v : null);
  const fix = (e) => (e && typeof e === 'object' && 'confidence' in e ? { ...e, confidence: inRange(e.confidence) } : e);
  const fixAll = (x) => (Array.isArray(x) ? x.map(fix) : Object.fromEntries(Object.entries(x).map(([k, e]) => [k, fix(e)])));
  if (!parsed || typeof parsed !== 'object') return parsed;
  const items = parsed.invoices?.items;
  return {
    ...parsed,
    ...(parsed.field_evidence && typeof parsed.field_evidence === 'object' ? { field_evidence: fixAll(parsed.field_evidence) } : {}),
    ...(Array.isArray(parsed.document_list) ? { document_list: parsed.document_list.map(fix) } : {}),
    ...(Array.isArray(items) ? {
      invoices: {
        ...parsed.invoices,
        items: items.map((item) => ({
          ...item,
          ...('evidence' in item ? { evidence: fix(item.evidence) } : {}),
          ...('vitamin_confidence' in item ? { vitamin_confidence: inRange(item.vitamin_confidence) } : {}),
        })),
      },
    } : {}),
  };
}

// document_list (system checklist step 1) is information only: the model is asked for it (required in the schema it
// gets), but a missing or malformed list is dropped — never a failed reading. Returns the fields and the schema to check
// them against (document_list not required).
// ponytail: a very long claim can still hit the answer's token reserve partly because of this list; cap or move it to
// its own call if that shows up in the AI call log.
function withoutBadDocumentList(parsed, schema) {
  const listSchema = schema.properties?.document_list;
  if (!listSchema || !parsed || typeof parsed !== 'object') return { fields: parsed, schema };
  const readingSchema = { ...schema, required: (schema.required || []).filter((k) => k !== 'document_list') };
  if ('document_list' in parsed && ajv.validate(listSchema, parsed.document_list)) return { fields: parsed, schema: readingSchema };
  const { document_list: _dropped, ...rest } = parsed;
  return { fields: rest, schema: readingSchema };
}

// field_evidence (SYSTEM_4 E3b) must describe the value actually kept: when code replaces a key field, its entry is
// replaced too (evidence) or dropped (null — "not recorded" beats a wrong reason). Fields without the list: unchanged.
// "Account Number" (or "Account No") followed by a number of 6 to 20 digits, on the same line or the next one.
const ACCOUNT_NUMBER_LABEL = /account\s*(?:number|no\.?)\s*[:\-]?[ \t]*\n?[ \t]*([0-9][0-9 \-]{4,28}[0-9])/gi;
// The label as the last line of one page and the number as the first line of the next (AYA-CL-26016756): each page is
// transcribed alone, so the label page reads "unclear" and the number page shows a bare number.
const LABEL_AT_PAGE_END = /account\s*(?:number|no\.?)\s*[:\-]?[ \t]*(?:unclear|illegible)?\s*$/i;
const NUMBER_AT_PAGE_START = /^(?:\[[^\]]+\][ \t]*\n)?[ \t]*([0-9][0-9 \-]{4,28}[0-9])[ \t]*(?:\n|$)/;

/**
 * Deterministic backstop for the bank account number (AYA-CL-26043766): the AI read it as "unclear" on the typed
 * e-claim page while page 12 printed it clearly, so the case asked the customer for a number they had given. When the
 * AI read no number, the page transcripts are searched for the "Account Number" label, also a label that ends one
 * page with the number starting the next (AYA-CL-26016756). One distinct number fills the field as sure (owner,
 * 2026-11-10: a number printed after its label is not a doubt, so it passes; it was 0.6, unsure, before). Several
 * different numbers, or none: the field stays empty, as the AI left it.
 *
 * A number the AI did read is kept as digits only: "0042-6005-0002-9203" → "0042600500029203" (production, CB Bank,
 * owner 2026-12-28). Anything but digits, spaces and dashes stays as read, so the format check still flags a misread.
 */
function fillAccountNumberFromText(fields, transcriptChunks = []) {
  if (!fields?.bank) return fields;
  const read = fields.bank.bank_account_number;
  if (read) {
    const digits = String(read).replace(/[\s-]+/g, '');
    return /^[0-9\u1040-\u1049]+$/.test(digits) ? { ...fields, bank: { ...fields.bank, bank_account_number: digits } } : fields;
  }
  const found = new Map(); // number → page
  transcriptChunks.forEach((chunk, index) => {
    const page = /^\[([^\]]+)\]/.exec(chunk)?.[1] ?? null;
    const matches = [...chunk.matchAll(ACCOUNT_NUMBER_LABEL)];
    const carried = index > 0 && LABEL_AT_PAGE_END.test(transcriptChunks[index - 1]) ? NUMBER_AT_PAGE_START.exec(chunk) : null;
    for (const match of carried ? [...matches, carried] : matches) {
      const number = match[1].replace(/[ \-]/g, '');
      if (number.length >= 6 && number.length <= 20 && !found.has(number)) found.set(number, page);
    }
  });
  if (found.size !== 1) return fields;
  const [[number, page]] = [...found];
  return replaceEvidence({ ...fields, bank: { ...fields.bank, bank_account_number: number } }, 'bank.bank_account_number', {
    page,
    confidence: 0.9,
    reason: `Found by text search: the number printed after "Account Number" on ${page ?? 'a page'}.`,
  });
}

function replaceEvidence(fields, field, evidence) {
  if (!Array.isArray(fields.field_evidence)) return fields;
  const others = fields.field_evidence.filter((e) => e.field !== field);
  return { ...fields, field_evidence: evidence ? [...others, { field, ...evidence }] : others };
}

/**
 * Deterministic backstop, same reasoning as normalizeIdentityConsistency above: verified
 * against real data (2026-08-24, incomplete/jd2 with a delegation letter attached) that the
 * model can return delegation_letter.present: false alongside legible: true and other
 * fields non-null — an internally contradictory result (nothing to judge legibility or
 * fields *of* a document that isn't there). Whether present is true is what everything else
 * on this object depends on, so force the rest to null whenever it isn't.
 */
function normalizeDelegationLetter(fields) {
  if (fields.delegation_letter?.present === true) return fields;

  return {
    ...fields,
    delegation_letter: {
      ...fields.delegation_letter,
      present: false,
      legible: null,
      delegator_name: null,
      delegator_nrc: null,
      authorized_payee_name: null,
      authorized_payee_contact: null,
    },
  };
}

// true is the strongest claim either way (a positive read confirming the thing IS there),
// while false/null both just mean "this particular read didn't confirm it" — a genuine
// duplicate-scan situation (see dedupeInvoiceItems below) means one of the two reads simply
// caught more than the other, not that the two readings disagree about reality. Preferring
// true on merge is the same "don't let a noisier read silently defeat a clearer one" logic
// synthesize.md already applies to duplicate delegation-letter scans.
function preferAffirmative(a, b) {
  if (a === true || b === true) return true;
  if (a === false || b === false) return false;
  return null;
}

// The less sure of the two reads' evidence (SYSTEM_4 E3b) — it covers the amount and the date, and the merged date can
// come from either read, so the lower confidence is the honest one.
function lessSureEvidence(a, b) {
  if (!a || !b) return a || b;
  return (b.confidence ?? 1) < (a.confidence ?? 1) ? b : a;
}

// Every name the reads of one voucher gave, when they differ — so a merge never drops a name.
function mergedNames(a, b, field, readField) {
  const names = [...new Set([a, b].flatMap((item) => item[readField] || [item[field]]).filter((name) => typeof name === 'string' && name.trim()))];
  return names.length > 1 ? { [readField]: names } : {};
}

// Every field listed on purpose — a new voucher field must decide here which read wins.
function mergeInvoiceItemPair(a, b) {
  const hasVitamin = preferAffirmative(a.has_vitamin_or_supplement, b.has_vitamin_or_supplement);
  // The confidence of the read whose answer was kept (true wins: preferAffirmative).
  const vitaminRead = a.has_vitamin_or_supplement === hasVitamin ? a : b;
  return {
    ...(a.evidence || b.evidence ? { evidence: lessSureEvidence(a.evidence, b.evidence) } : {}),
    ...('line_total' in a || 'line_total' in b ? { line_total: a.line_total ?? b.line_total ?? null } : {}),
    // One entry per name (both reads may list the same line); a plain name is an older case's reading.
    ...(a.vitamin_items || b.vitamin_items ? {
      vitamin_items: [...[...(a.vitamin_items || []), ...(b.vitamin_items || [])].reduce((byName, v) => {
        const name = typeof v === 'string' ? v : v?.name;
        if (name && (!byName.has(name) || byName.get(name)?.amount == null)) byName.set(name, v); // keep a read amount
        return byName;
      }, new Map()).values()],
    } : {}),
    ...('vitamin_confidence' in a || 'vitamin_confidence' in b ? { vitamin_confidence: vitaminRead.vitamin_confidence ?? null } : {}),
    subtotal: a.subtotal,
    voucher_type: a.voucher_type,
    // Previously dropped entirely (neither a.date nor b.date was ever read here) — silently
    // lost the date on every merge, duplicate or not, breaking document-checking's own
    // INVOICE_DATE_INCONSISTENT check for any case that ever went through this merge.
    date: a.date ?? b.date,
    // Owner 2026-10-26: read by document-checking's INVOICE_NAME_INCONSISTENT. The name is not a merge key (two spellings
    // of one voucher would count its amount twice), so when the two reads differ every name read is kept in
    // patient_names_read and the name check compares each one.
    ...('patient_name' in a || 'patient_name' in b ? { patient_name: a.patient_name ?? b.patient_name ?? null } : {}),
    ...mergedNames(a, b, 'patient_name', 'patient_names_read'),
    // SYSTEM_5 hospital name (owner 2026-10-27): read by document-checking's HOSPITAL_NAME_INCONSISTENT, kept the same way.
    ...('hospital_or_clinic_name' in a || 'hospital_or_clinic_name' in b ? { hospital_or_clinic_name: a.hospital_or_clinic_name ?? b.hospital_or_clinic_name ?? null } : {}),
    ...mergedNames(a, b, 'hospital_or_clinic_name', 'hospital_names_read'),
    legible: preferAffirmative(a.legible, b.legible),
    has_itemized_breakdown: preferAffirmative(a.has_itemized_breakdown, b.has_itemized_breakdown),
    has_vitamin_or_supplement: hasVitamin,
    has_clinic_stamp_or_doctor_signature: preferAffirmative(a.has_clinic_stamp_or_doctor_signature, b.has_clinic_stamp_or_doctor_signature),
  };
}

// Two non-null dates that actually disagree is real, specific evidence of two separate
// physical visits, not two reads of the same voucher — a duplicate-scan situation only ever
// produces the SAME date twice, or a date missing on one of the two passes (same read-
// confidence variance already documented for legible/stamp/breakdown above). Verified against
// real data 2026-09-16 (case 41f3ca63-d6eb-47e0-8c1a-36a5ed1c5ffe): two genuinely separate
// 57,000 consultation vouchers, 21-Aug and 28-Aug, same flat package price both visits,
// wrongly collapsed into one by subtotal+voucher_type alone.
//
// Exception, added same day after a second real case (b54cf47f-...): the SAME physical
// voucher, read once from each of two source PDFs, came back "2024-07-25" and "2026-07-25" —
// identical day-of-month and month, only the year differs. Treating that as a real conflict
// wrongly kept it split, double-counting one real voucher. A same-day-of-month, same-month,
// different-year pair is a specific, narrow OCR failure (a single year-digit misread — the
// same failure class as this session's other digit-misread findings), not two real visits;
// two genuinely separate visits essentially never land on the exact same day-of-month in a
// different year, unlike differing by days/weeks within the same year (the 21-Aug/28-Aug
// case above, still correctly treated as a real conflict).
function invoiceItemDatesConflict(a, b) {
  if (a.date == null || b.date == null || a.date === b.date) return false;
  const sameDayAndMonth = a.date.length === 10 && b.date.length === 10 && a.date.slice(5) === b.date.slice(5);
  return !sameDayAndMonth;
}

/**
 * Deterministic guard on top of synthesize.md's own "collapse duplicate-signature entries"
 * instruction — that instruction alone has, verified against the same real case (complete/1,
 * Hlaing Myo Oo) on more than one occasion, not reliably stopped the model from reporting
 * one physical voucher as two invoices.items[] entries.
 *
 * Fix 2 (2026-08-25): the original version only collapsed a pair when every field matched
 * exactly. Verified against real data that this is too strict — a second occurrence of the
 * same complete/1 voucher came back with matching subtotal/voucher_type (23000/pharmacy) but
 * disagreeing legible (true vs null) and has_clinic_stamp_or_doctor_signature (true vs
 * false), because one of the two read passes simply caught the stamp/legibility and the
 * other didn't. Grouping keys on subtotal + voucher_type — the two fields describing what
 * the voucher actually IS, stable across re-reads of the same physical document, unlike
 * legible/has_clinic_stamp_or_doctor_signature/has_itemized_breakdown/
 * has_vitamin_or_supplement, which are read-confidence judgments that can genuinely vary
 * between two passes over the same image. Items with a null subtotal are left ungrouped —
 * not enough signal to safely treat as a duplicate of anything.
 *
 * Fix 3 (2026-09-16): "two genuinely separate vouchers sharing the exact same subtotal and
 * voucher_type" was assumed unlikely enough not to guard against — that assumption is now
 * disproven by real data (see invoiceItemDatesConflict's own comment: two same-priced
 * consultation packages, one week apart). A same-key pair is now only merged when their
 * dates don't actively conflict; two same-key items with clearly different dates are kept
 * as separate entries instead. This directly affects downstream amount checks
 * (document-checking's VOUCHER_AMOUNT_MISMATCH) and claim payload construction
 * (ias-claim-preparation would otherwise silently drop a real voucher from the claim total).
 */
function dedupeInvoiceItems(fields) {
  const items = fields.invoices?.items;
  if (!Array.isArray(items) || items.length < 2) return fields;

  const deduped = [];
  for (const item of items) {
    if (item.subtotal == null) {
      deduped.push(item);
      continue;
    }
    const matchIndex = deduped.findIndex(
      (existing) =>
        existing.subtotal === item.subtotal &&
        existing.voucher_type === item.voucher_type &&
        !invoiceItemDatesConflict(existing, item)
    );
    if (matchIndex === -1) {
      deduped.push(item);
    } else {
      deduped[matchIndex] = mergeInvoiceItemPair(deduped[matchIndex], item);
    }
  }

  if (deduped.length === items.length) return fields;
  return { ...fields, invoices: { ...fields.invoices, items: deduped } };
}

function linkedChunkOrigin(chunk) {
  const match = chunk.match(LINKED_CHUNK_PATTERN);
  return match ? match[1] : null;
}

function ownPageChunkOrigin(chunk) {
  if (LINKED_CHUNK_PATTERN.test(chunk)) return null; // a linked chunk's own label also contains " - page N]"
  const match = chunk.match(OWN_PAGE_CHUNK_PATTERN);
  return match ? match[1] : null;
}

/**
 * Picks which already-computed transcript chunk to re-ask about, given the chunk where the
 * heading/label match was found. Two real shapes verified against real sample data:
 *  - Embedded photo (complete/1, complete/2): the heading ("Medical Record Photos") and the
 *    actual clinic letterhead content are on the SAME page/chunk — use it directly.
 *  - External link (incomplete/jd2): the form only has a field label ("Medical Records")
 *    plus a URL on that page — the real content is in a SEPARATE chunk produced by
 *    transcribeLinkedDocuments for that same top-level attachment. This template
 *    consistently lists the medical-record link before the bills link (verified against both
 *    real submission forms in the samples), so the first linked chunk belonging to the same
 *    originating attachment, scanning forward from the heading chunk, is the medical
 *    record's own content, not the bill's. Stops as soon as scanning reaches a different
 *    attachment entirely (no such linked chunk exists for this one) and falls back to the
 *    heading chunk itself — the embedded-photo case, unchanged from before this existed.
 */
function findMedicalRecordFallbackChunk(transcriptChunks, headingIndex) {
  const headingChunk = transcriptChunks[headingIndex];
  const originFilename = ownPageChunkOrigin(headingChunk);
  if (!originFilename) return headingChunk;

  for (let i = headingIndex + 1; i < transcriptChunks.length; i += 1) {
    const chunk = transcriptChunks[i];
    if (linkedChunkOrigin(chunk) === originFilename) return chunk;
    if (ownPageChunkOrigin(chunk) !== originFilename) break; // moved on to a different attachment
  }

  return headingChunk;
}

/**
 * Every chunk belonging to the same originating attachment as the heading chunk (own-page
 * chunks matching the same filename, plus any linked chunk for that filename), in transcript
 * order — unlike findMedicalRecordFallbackChunk's single-chunk pick, used by the
 * present-but-illegible rescue below because the missing identity info can genuinely sit on
 * a different, clearly legible page of the very same attachment rather than the one page the
 * heading itself points at. Verified against real data 2026-08-26, demo/complete/1 (Yu Wah
 * Khaing): the clinical note photo directly under "Medical Records" is illegible on its own,
 * but the very next page in that same attachment is a clean, legible patient-registration
 * page carrying the patient's name — the main synthesis call had this same page in its
 * context already and still didn't use it, so a second, narrower, name-focused ask over just
 * this attachment's own pages gets a fair second look without the rest of the claim form's
 * unrelated content competing for attention.
 */
function gatherAttachmentChunks(transcriptChunks, headingIndex) {
  const headingChunk = transcriptChunks[headingIndex];
  const originFilename = ownPageChunkOrigin(headingChunk) || linkedChunkOrigin(headingChunk);
  if (!originFilename) return [headingChunk];

  return transcriptChunks.filter(
    (chunk) => ownPageChunkOrigin(chunk) === originFilename || linkedChunkOrigin(chunk) === originFilename
  );
}

// Below this, treat the primary call's own present:true as too shaky to trust outright and
// worth a narrower second look — same threshold every other confidence-gated judge in this
// codebase uses (member-verification/checks.js's compare() is the one deterministic
// exception; identityJudgment.js, ias-claim-preparation's pickers, and policy-exclusion's
// judge all gate at 0.5).
const MEDICAL_RECORD_LOW_CONFIDENCE_THRESHOLD = 0.5;

// A second, independent trigger alongside the confidence number itself — verified against
// real data (2026-09-16, case a5fbb7dd-7359-415c-94c5-5e9716df922b, same underlying document
// as case c9430f24) that the model can name the exact confusion extract-fields.md warns
// against directly in its own presence_reason text ("Medical record header/invoice from Pun
// Hlaing Clinic...") while still reporting presence_confidence: 1 — the confidence number
// alone isn't a reliable enough signal on its own. The model contradicting itself in words is
// a stronger, more specific tell than the number it also happened to report.
// `s?` on each word — verified against real data (2026-09-16, case
// ee12e90e-fb8a-48b3-a626-4b254fd9e94a, same underlying document as a5fbb7dd/c9430f24): the
// model's presence_reason said "the attached invoices serve as the proof..." (plural), which
// the original singular-only \binvoice\b missed entirely — "invoices" has no word boundary
// right after "invoice" (the "s" is still a word character), so it silently didn't match.
const BILL_LIKE_DOCUMENT_PATTERN = /\b(invoices?|bills?|receipts?)\b/i;

function mentionsBillLikeDocument(reason) {
  return typeof reason === 'string' && BILL_LIKE_DOCUMENT_PATTERN.test(reason);
}

/**
 * Three rescue paths, all re-asking with a single, narrow, text-only call (cheap — no
 * re-rasterization, no new vision call) scoped to already-computed transcript chunks, not the
 * whole-case merge the main synthesis call already did:
 *
 * 1. Missing entirely (medical_record.present !== true): fallback for a confirmed false
 *    negative — the main call missed a medical record that was genuinely present (verified
 *    against real data — complete/1, Hlaing Myo Oo — a page explicitly headed "Medical Record
 *    Photos", with a legible clinic letterhead and doctor's stamp, still came back
 *    present: false). Scoped to the one chunk findMedicalRecordFallbackChunk picks.
 *
 * 2. Present but illegible (medical_record.legible === false): same idea, different gap —
 *    the record was found but a detail (typically patient_name) couldn't be read from the one
 *    page the model focused on, even though a companion page of the same attachment has it
 *    (see gatherAttachmentChunks above). Only accepted if it actually improves on the
 *    original — confirms legible AND finds a patient_name — otherwise the original illegible
 *    result is kept rather than risking a same-or-worse re-ask silently overwriting it.
 *
 * 3. Present but low presence_confidence (< MEDICAL_RECORD_LOW_CONFIDENCE_THRESHOLD), OR the
 *    primary call's own presence_reason names a bill/invoice/receipt (see
 *    mentionsBillLikeDocument above) even though it reported present:true — the second half
 *    added after presence_confidence alone proved unreliable: verified against real data
 *    (case a5fbb7dd-..., same document as c9430f24) that the model can describe the evidence
 *    as "Medical record header/invoice from..." in its own words while still scoring
 *    confidence 1. Both are the false-positive counterpart of #1 — the primary call isn't
 *    (or shouldn't be) sure this is really a medical record (see extract-fields.md's own
 *    presence_confidence instructions, added specifically to catch a bill/invoice being
 *    misread as one). Was previously "fixed" with
 *    a blunt code-level guard (invalidateCopiedMedicalRecord, an exact-text match between
 *    diagnosis_or_treatment and the claim form's own illness text) that forced present:false
 *    outright — reverted 2026-09-16 after it produced a real false positive of its own (case
 *    90a3c71e-9dc3-4003-bc63-2271cc1c607e / Shin Minn Thi): a genuine, independently-written
 *    clinical note whose diagnosis ("Renal Colic") legitimately matched the claim form's own
 *    stated illness — an expected, common coincidence for a short diagnosis label, not
 *    evidence of copying. A single blind string-match can't tell those two situations apart;
 *    asking the model again, narrowly, using the SAME fallback prompt that already explicitly
 *    says "not a voucher/bill" (medical-record-fallback.md), can. Unlike #1/#2, this path
 *    trusts the re-ask's answer either way it comes out (including present: false) — the
 *    whole point of asking again here is to resolve the primary call's own stated doubt, not
 *    to only accept an improvement.
 *
 * All three only trigger when the page transcripts themselves contain this template's own
 * fixed label text — a deterministic contradiction/gap, not a guess. If a rescue still can't
 * confirm a real, legible record, the original result is left as-is (paths #1/#2) — no
 * escalation path; the existing INCOMPLETE/resubmit-request flow is the safety net, not a new
 * manual-review state (confirmed: no manual review at this stage of the project).
 */
async function applyMedicalRecordFallback(fields, transcriptChunks, extraReadings = []) {
  const record = fields.medical_record || {};
  const missingEntirely = record.present !== true;
  const presentButIllegible = record.present === true && record.legible === false;
  const presentButLowConfidence =
    record.present === true &&
    record.legible !== false &&
    ((record.presence_confidence ?? 1) < MEDICAL_RECORD_LOW_CONFIDENCE_THRESHOLD ||
      mentionsBillLikeDocument(record.presence_reason));
  if (!missingEntirely && !presentButIllegible && !presentButLowConfidence) return fields;

  const headingIndex = transcriptChunks.findIndex((chunk) => MEDICAL_RECORD_HEADING_PATTERN.test(chunk));
  if (headingIndex === -1) return fields;

  const pagesText = presentButIllegible
    ? gatherAttachmentChunks(transcriptChunks, headingIndex).join('\n\n')
    : findMedicalRecordFallbackChunk(transcriptChunks, headingIndex);
  // The dates read from the photos of these pages (pageDates.js).
  const photoDates = extraReadings.filter((reading) => [...datesByPage([reading]).keys()].some((page) => pagesText.includes(`[${page}]`)));
  const critical = criticalReadingsForPages(extraReadings, pagesText);
  const userText = [pagesText, ...photoDates, ...(critical.length ? [CRITICAL_GUIDANCE, ...critical] : [])].join('\n\n');

  let fallback;
  try {
    fallback = await synthesizeJson({
      systemPrompt: MEDICAL_RECORD_FALLBACK_PROMPT,
      userText,
      jsonSchema: MEDICAL_RECORD_FALLBACK_SCHEMA,
    });
    // This call copies the date as written ("25/4/2023"); every other date is YYYY-MM-DD.
    if (fallback?.date) fallback.date = toIsoDate(fallback.date) ?? fallback.date;
  } catch {
    return fields; // fallback call itself failing is no worse than the status quo
  }

  // The text decides the ICD-10 code before the claim form (2026-12-30), so it comes from the record this call read. None
  // there: the first reading's stays, but not when that reading may have been of a bill (low confidence).
  const merged = { ...fallback, diagnosis_or_treatment: fallback?.diagnosis_or_treatment ?? (presentButLowConfidence ? null : record.diagnosis_or_treatment ?? null) };

  if (presentButIllegible) {
    const improved = fallback?.present === true && fallback?.legible === true && fallback?.patient_name;
    return improved ? { ...fields, medical_record: merged } : fields;
  }

  if (presentButLowConfidence) {
    return { ...fields, medical_record: merged };
  }

  if (fallback?.present !== true) return fields;
  return { ...fields, medical_record: merged };
}

// No medical record date, but a page that can be the record shows the visit date on its photo (AYA-CL-26034880: the AI
// listed the doctor's page as "other"). Not on a vision claim with an eye test slip: that slip is its medical record.
function missedRecordDate(fields, read, label) {
  const visit = visitDate(fields);
  const listed = new Map((fields.document_list || []).filter((d) => d.page).map((d) => [label(d.page), d.kind]));
  if (!visit || [...listed.values()].includes('eye_test_slip')) return fields;
  const canBeRecord = (kind) => kind === 'other' || kind === 'medical_book_cover' || MEDICAL_KINDS.has(kind);
  const found = [...read].find(([page, dates]) => canBeRecord(listed.get(page)) && datesLike(visit, dates));
  if (!found) return fields;
  const [page, dates] = found;
  const reason = `No medical record date was saved, but the photo on ${page} reads ${datesLike(visit, dates)}, the visit date: look if this page is the medical record.`;
  return replaceEvidence(fields, 'medical_record.date', { page, confidence: 0, reason, photo: reason });
}

const visitDate = (fields) => fields.claim?.accident_date || fields.claim?.appointment_date;

// Another date on a medical page that matches the claim form and a voucher, while another one was saved (users,
// 2026-12-29; AYA-CL-26043951: 4 Sep saved, page 4 shows 12.10.26). Shown to the person, never saved by itself: the record
// can really be of another day (AYA-CL-26021418), or the date can match by chance. Not on an invoice or a receipt.
function matchingRecordDate(fields, read, label) {
  const visit = visitDate(fields);
  if (!visit || visit === fields.medical_record?.date || !(fields.invoices?.items || []).some((item) => item.date === visit)) return null;
  const page = (fields.document_list || []).filter((d) => d.page && MEDICAL_KINDS.has(d.kind)).map((d) => label(d.page))
    .find((p) => datesLike(visit, read.get(p)));
  return page ? { date: visit, page, text: `The photo on ${page} also shows ${datesLike(visit, read.get(page))}, which matches the claim form and a voucher (${visit}).` } : null;
}

// The saved medical record date against the photo of its own page (pageDates.js). Not on it: the value is marked unsure,
// with both dates in the reason, and a person decides (holdForReview.js). On it: the date as written is kept for a failed
// date check. photo: that text, on the value's evidence, so it goes when a person sets or confirms the value.
// Its page: the one the AI named, else the medical pages it dated that day, else every medical page.
function checkRecordDate(fields, extraReadings) {
  const date = fields.medical_record?.date;
  const evidence = Array.isArray(fields.field_evidence) ? fields.field_evidence.find((e) => e.field === 'medical_record.date') : null;
  const read = datesByPage(extraReadings);
  const label = (page) => String(page).trim().replace(/^\[|\]$/g, ''); // the AI copies the brackets at times
  const medical = (fields.document_list || []).filter((d) => d.page && MEDICAL_KINDS.has(d.kind));
  const sameDay = medical.filter((d) => d.date === date);
  if (!date) return missedRecordDate(fields, read, label);
  const pages = (evidence?.page ? [evidence] : (sameDay.length ? sameDay : medical)).map((d) => label(d.page));
  // A page with no photo reading (typed, or the reading failed) can hold the date: no doubt then.
  const match = matchingRecordDate(fields, read, label);
  const withMatch = (photo) => ({ ...(photo && { photo }), ...(match && { match }) });
  const shown = pages.find((page) => datesLike(date, read.get(page)));
  if (shown) {
    const photo = `The photo on ${shown} reads ${datesLike(date, read.get(shown))}.`;
    return replaceEvidence(fields, 'medical_record.date', { confidence: null, reason: null, ...evidence, page: shown, ...withMatch(photo) });
  }
  if (!pages.length || !pages.every((page) => read.has(page))) {
    return match ? replaceEvidence(fields, 'medical_record.date', { confidence: null, reason: null, page: null, ...evidence, ...withMatch(null) }) : fields;
  }
  const [page] = pages;
  const reason = recordDateDoubt(date, read.get(page));
  return replaceEvidence(fields, 'medical_record.date', { page, confidence: 0, reason, ...withMatch(reason) });
}

/**
 * Day 1: exactly one enabled route, so its extraction_schema is used regardless of the
 * final route decision (a "fallback" result just comes back all-null, which the schema
 * already permits). This stops being valid once a second route exists — at that point
 * the schema needs to vary per candidate route, not be fixed to routes[0].
 */
// `reason` is ordered before `route`/`confidence` deliberately, not just alphabetically —
// verified against real data (2026-08-24, incomplete/jd2 with a delegation letter
// attached): with `route` first, the model would sometimes reason its way to the correct
// conclusion inside `reason`'s own text ("...Therefore, the correct route is
// ayas_member_claim") while `route` itself still held an earlier, already-committed wrong
// value (`fallback`) from before that reasoning happened — a self-correction in the prose
// that never propagated back to the structured field next to it. Putting `reason` first
// makes the model write out its evidence/reasoning before it has to commit to `route`, so
// the committed value is consistent with the conclusion instead of preceding it.
function buildRouteSchema(routes) {
  return {
    type: 'object',
    required: ['reason', 'route', 'confidence'],
    properties: {
      reason: { type: 'string' },
      route: { enum: [...routes.map((r) => r.routeKey), 'fallback'] },
      confidence: { type: 'number' },
    },
  };
}

/**
 * Task 1 only: which route (if any) this submission matches — a small, fast call with no
 * extraction schema attached, so its cost/latency never grows with however large a route's
 * own schema gets (and, once a second route exists, it's what tells extractFields below
 * which schema is actually the right one to use — the old combined call always used
 * routes[0].extractionSchema regardless of which route matched, a Day-1-only assumption).
 */
async function decideRoute(transcriptChunks, emailContext, routes) {
  const routeList = routes
    .map((r) => `- ${r.routeKey}: ${r.label} (insurer=${r.insurer}, claim_type=${r.claimType})`)
    .join('\n');

  const responseSchema = buildRouteSchema(routes);

  const userText = [
    'Available routes:',
    routeList,
    '',
    'Email content:',
    emailContext || '(no email body text)',
    '',
    'Page transcripts:',
    transcriptChunks.join('\n\n'),
  ].join('\n');

  const parsed = await synthesizeJson({ systemPrompt: ROUTE_DECISION_PROMPT, userText, jsonSchema: responseSchema, label: 'route-decision' });

  const validate = ajv.compile(responseSchema);
  if (!validate(parsed)) {
    return { schemaValidationError: ajv.errorsText(validate.errors) };
  }
  return { reason: parsed.reason, route: parsed.route, confidence: parsed.confidence, schemaValidationError: null };
}

/**
 * Task 2 only: field extraction against the ONE route that actually matched (never
 * routes[0] — see decideRoute above). Only ever called once a route has matched; there's no
 * schema to extract into otherwise. Runs the same normalization chain as before, minus the
 * two identity_consistency-only normalizers (removed along with Task 3 — see
 * document-checking/checklist.js's checkDelegationLetterRequired comment for the one live
 * check that depended on it).
 */
// extraReadings: per page (pushPage), given after the page transcripts as their own section (extract-fields.md).
// about: a note on what the pages are, given before them (REPLY_PAGES_NOTE).
async function extractFields(transcriptChunks, matchedRoute, extraReadings = [], about = null) {
  const responseSchema = matchedRoute.extractionSchema;
  // A photo supplement never crosses an ambiguous filename/page boundary.
  if (criticalReadings(extraReadings).length) extraReadings = [...withoutCriticalReadings(extraReadings), ...safeCriticalReadings(extraReadings, transcriptChunks)];
  // Reviewer notes from past claims of the same hospital — lessons only, no values (SYSTEM_4 F3, ai-feedback/memory.js).
  const { block: notes, learnedFrom } = await pastCorrectionNotes(transcriptChunks);
  const ask = async (readings) => {
    const extraSection = readings.length ? ['', 'Extra readings of some pages:', ...(criticalReadings(readings).length ? [CRITICAL_GUIDANCE] : []), readings.join('\n\n')] : [];
    const userText = [...(about ? [about] : []), 'Page transcripts:', transcriptChunks.join('\n\n'), ...extraSection, ...(notes ? ['', notes] : [])].join('\n');
    return dropOutOfRangeEvidence(await synthesizeJson({
      systemPrompt: EXTRACT_FIELDS_PROMPT, userText, jsonSchema: responseSchema, label: 'extract-fields',
      // The answer gets the output reserve the token budget keeps for it: a model caught in a loop is cut off there
      // (→ AnswerCutOffError → a person reads the documents) instead of running for minutes (E3 check 2026-10-15).
      maxTokens: config.llm.outputReserveTokens,
    }));
  };
  let parsed;
  try {
    parsed = await ask(extraReadings);
  } catch (error) {
    const invalidOutput = error instanceof DocumentsTooLongError || error instanceof SyntaxError || error.message === 'LLM response content is empty' || error.message === 'Unable to parse LLM JSON response';
    if (!invalidOutput || !criticalReadings(extraReadings).length) throw error;
    extraReadings = withoutCriticalReadings(extraReadings);
    parsed = await ask(extraReadings);
  }
  let { fields: checked, schema: readingSchema } = withoutBadDocumentList(parsed, responseSchema);
  let validate = ajv.compile(readingSchema);
  if (!validate(checked) && criticalReadings(extraReadings).length) {
    extraReadings = withoutCriticalReadings(extraReadings);
    parsed = await ask(extraReadings);
    ({ fields: checked, schema: readingSchema } = withoutBadDocumentList(parsed, responseSchema));
    validate = ajv.compile(readingSchema);
  }
  if (!validate(checked)) {
    return { extractedFields: null, schemaValidationError: ajv.errorsText(validate.errors) };
  }

  const normalizedFields = normalizeClaimantDob(normalizeDelegationLetter(dedupeInvoiceItems(fieldEvidenceList(checked))), transcriptChunks);
  const withFallback = await applyMedicalRecordFallback(normalizedFields, transcriptChunks, extraReadings);
  // The fallback may have re-read the medical record from another page: the first read's evidence for its date no longer applies.
  const withRecordDate = withFallback.medical_record?.date !== normalizedFields.medical_record?.date
    ? replaceEvidence(withFallback, 'medical_record.date', null)
    : withFallback;
  const withDateChecked = checkNoteText(checkRecordDate(withRecordDate, extraReadings), transcriptChunks,
    [...withoutCriticalReadings(extraReadings), ...noteReadings(extraReadings, transcriptChunks)]);
  // A lab voucher off the medical record date: the doctor's note and follow-up period are read too (doctorFollowUp.js).
  const extractedFields = await readDoctorFollowUpWithEvidence(fillAccountNumberFromText(withDateChecked, transcriptChunks), transcriptChunks, extraReadings);
  return { extractedFields: learnedFrom.length ? { ...extractedFields, learnedFrom } : extractedFields, schemaValidationError: null };
}

/**
 * A reply's new pages, read on their own and added to the case's fields (replyMerge.js) — the one way both flows do it.
 *   previous: the case's fields; documentCheckResult: the last check (its failed lines are what the customer was asked);
 *   newChunks / newExtra: the new pages only; allChunks: every page (the doctor's follow-up can need an old one).
 * → { extractedFields, nextCheck: 'member' | 'documents', message }, or null: read the whole claim again, as a first time.
 */
async function readDoctorFollowUpWithEvidence(fields, chunks, readings) {
  const supplemented = withCriticalReadings(chunks, readings);
  const result = await readDoctorFollowUp(fields, supplemented);
  // The existing reader returns the input unchanged on failure. Try the original input once if the optional
  // evidence made the call fail (including exceeding the text budget); existing no-op cases stay no-ops.
  return supplemented !== chunks && result === fields ? readDoctorFollowUp(fields, chunks) : result;
}

async function readReplyPages({ previous, documentCheckResult, route, newChunks, newExtra = [], allChunks, allExtra = newExtra }) {
  let reading;
  try {
    reading = await extractFields(newChunks, route, newExtra, REPLY_PAGES_NOTE);
  } catch (error) {
    if (!(error instanceof DocumentsTooLongError)) throw error;
    return null;
  }
  if (reading.schemaValidationError) return null;
  const merged = mergeReading(previous, reading.extractedFields, {
    pages: newChunks.map((chunk) => /^\[(.+? - page \d+)\]/.exec(chunk)?.[1] ?? chunk.slice(0, 80)),
    openCodes: failedCodes(documentCheckResult),
  });
  if (!merged) return null;
  // The new pages can hold the doctor's note for an old lab voucher, or the other way round. A person's period stays.
  const periodSet = (merged.fields.corrections || []).some((c) => c.item === 'medical_record.follow_up');
  const extractedFields = periodSet ? merged.fields : await readDoctorFollowUpWithEvidence(merged.fields, allChunks, allExtra);

  // Everything on the claim form, and the vouchers (balance, claims on the same date), is used by the member check.
  const member = merged.changed.some((item) => /^(claimant|policy|claim|medical|bank|invoices)\./.test(item));
  const differences = [...merged.differences.map((d) => d.label), ...(merged.vouchersAdded ? [`${merged.vouchersAdded} new voucher(s)`] : [])];
  return {
    extractedFields,
    nextCheck: member ? 'member' : 'documents',
    message: `${newChunks.length} new page(s) read and added to the ${allChunks.length - newChunks.length} already read`
      + `${differences.length ? `; a person checks: ${differences.join(', ')}` : ''}${member ? '' : '; member details not changed, so the documents are checked next'}`,
  };
}

// The last check of the case was the document check: the member check before it passed, or a person let it pass. Only then
// is a reply added to the case: at a member stop the new documents are there to correct those values, so all is read again.
async function memberCheckPassed(caseId) {
  const last = await CaseEvent.findOne({
    where: { caseId, blockName: ['member-verification', 'api-member-verification', 'document-checking', 'api-document-checking'] },
    order: [['createdAt', 'DESC']],
  });
  return ['document-checking', 'api-document-checking'].includes(last?.blockName);
}

/**
 * The DB-independent core of recognition: given page transcripts already gathered (from a
 * Case's attachments, or from anywhere else — see recognizeFromPdfPaths below), route-
 * decide, then (only if a route matched) extract. Split out of recognizeCase so a source
 * that isn't a Case at all (a dev-only local-file preview) can reuse the exact same logic
 * instead of a second, drifting copy of it.
 */
// The whole claim's text is sent twice (route decision, field extraction). Too long for the model's context: a person
// reads it ("Needs manual reading") — never a call with pages cut off (SYSTEM_4 E4-27).
async function recognizeFromTranscripts(transcriptChunks, emailContext, routes, extraReadings = []) {
  try {
    return await recognizeWithinContext(transcriptChunks, emailContext, routes, extraReadings);
  } catch (error) {
    if (!(error instanceof DocumentsTooLongError)) throw error;
    return { outcome: 'MANUAL_REVIEW', recognizedType: null, reasonCode: 'DOCUMENTS_TOO_LONG', message: error.message, extractedFields: null };
  }
}

async function recognizeWithinContext(transcriptChunks, emailContext, routes, extraReadings = []) {
  const routeResult = await decideRoute(transcriptChunks, emailContext, routes);
  if (routeResult.schemaValidationError) {
    return {
      outcome: 'MANUAL_REVIEW',
      reasonCode: 'SCHEMA_VALIDATION_FAILED',
      message: routeResult.schemaValidationError,
      extractedFields: null,
    };
  }

  const matchedRoute = routes.find((r) => r.routeKey === routeResult.route);
  let outcome;
  let recognizedType = null;
  let reasonCode = null;

  if (matchedRoute && routeResult.confidence >= config.claimRecognition.confidenceThreshold) {
    outcome = 'RECOGNIZED';
    recognizedType = matchedRoute.routeKey;
  } else if (matchedRoute) {
    outcome = 'MANUAL_REVIEW';
    reasonCode = 'LOW_CONFIDENCE';
  } else {
    outcome = 'NOT_RECOGNIZED';
    reasonCode = 'NO_ROUTE_MATCH';
  }

  // No route matched (NOT_RECOGNIZED) means no schema to extract into — skip the call
  // entirely rather than spend it on a submission that isn't going anywhere. The old
  // combined call still ran extraction on a fallback route and had the model null
  // everything out itself; nothing downstream ever reads extractedFields for a
  // NOT_RECOGNIZED case (it just queues SUBMISSION_NOT_RECOGNIZED and stops there), so
  // `null` directly is equivalent and cheaper.
  if (!matchedRoute) {
    return { outcome, recognizedType, reasonCode, message: routeResult.reason, extractedFields: null };
  }

  const extraction = await extractFields(transcriptChunks, matchedRoute, extraReadings);
  if (extraction.schemaValidationError) {
    return {
      outcome: 'MANUAL_REVIEW',
      recognizedType,
      reasonCode: 'SCHEMA_VALIDATION_FAILED',
      message: extraction.schemaValidationError,
      extractedFields: null,
    };
  }

  return { outcome, recognizedType, reasonCode, message: routeResult.reason, extractedFields: extraction.extractedFields };
}

async function recognizeCase(caseRecord, routes) {
  const storage = getStorageAdapter();
  const attachments = await gatherAttachments(caseRecord.id);

  if (attachments.length === 0) {
    return { caseId: caseRecord.id, skipped: true, reason: 'no_attachments' };
  }

  const previous = caseRecord.extractedFields;
  const route = previous && routes.find((r) => r.routeKey === caseRecord.recognizedType);
  // The attachments the case's fields were read from (missing on a case read before 2026-12-29: read in full once).
  const read = new Set(previous?.documentsRead || []);
  const transcriptChunks = [];
  const extraReadings = [];
  const newChunks = [];
  const newExtra = [];
  for (const attachment of attachments) {
    const extra = [];
    const chunks = await transcribeAttachment(attachment, storage, extra, { reuse: Boolean(previous) });
    transcriptChunks.push(...chunks);
    extraReadings.push(...extra);
    if (!read.has(attachment.id)) {
      newChunks.push(...chunks);
      newExtra.push(...extra);
    }
  }
  // A linked document that could not be fetched is tried again next time: then nothing counts as read.
  const complete = !transcriptChunks.some((chunk) => chunk.startsWith(LINKED_DOCUMENT_MISSING));
  const documentsRead = complete ? { documentsRead: attachments.map((a) => a.id) } : {};
  const allStillThere = read.size > 0 && [...read].every((id) => attachments.some((a) => a.id === id));
  const settled = Boolean(route) && await memberCheckPassed(caseRecord.id);
  if (settled && complete && allStillThere && newChunks.length) {
    const reply = await readReplyPages({
      previous, documentCheckResult: caseRecord.documentCheckResult, route, newChunks, newExtra, allChunks: transcriptChunks, ...(criticalPhotoOn() ? { allExtra: extraReadings } : {}),
    });
    if (reply) {
      return {
        caseId: caseRecord.id, outcome: reply.nextCheck === 'member' ? 'RECOGNIZED' : 'READY_FOR_DOCUMENT_CHECKING',
        recognizedType: route.routeKey, reasonCode: null, message: reply.message, extractedFields: { ...reply.extractedFields, ...documentsRead },
      };
    }
  }

  // Inbound only — email-sender's own outbound replies (canned "Incorrect bank details...
  // please resubmit" boilerplate, etc.) must never feed back into extraction as if they
  // were claimant-provided content. This is reachable in practice, not just theoretical:
  // email-intake resets Case.currentStatus back to READY_FOR_DOCUMENT_READING whenever a
  // new inbound message brings new attachments, regardless of the case's current status —
  // so a customer replying to a MISSING_DOCUMENTS email re-triggers this exact query on a
  // thread that already contains our own prior reply.
  const emailMessages = await EmailMessage.findAll({
    where: { direction: 'inbound' },
    include: [{ model: EmailThread, where: { caseId: caseRecord.id } }],
  });
  const emailContext = emailMessages.map((m) => `Subject: ${m.subject || ''}\nBody: ${m.bodyText || ''}`).join('\n---\n');

  const result = await recognizeFromTranscripts(transcriptChunks, emailContext, routes, extraReadings);
  const extractedFields = result.extractedFields && { ...(settled ? keepDecided(previous, result.extractedFields) : result.extractedFields), ...documentsRead };
  return { caseId: caseRecord.id, ...result, extractedFields };
}

/**
 * Dev-only, DB-free entry point: given a list of local PDF file paths (no Case, no email,
 * no attachment storage), runs the exact same transcribe -> decide-route -> extract
 * pipeline as the real job, purely for reviewing what extraction would produce against an
 * arbitrary file — e.g. a sample not yet attached to any Case. Reads nothing from and
 * writes nothing to the database except the one existing read routes were already fetched
 * with (getEnabledRoutes, called by the caller). No email context — pass 'route decision
 * should ignore the missing email body' framing via the same "(no email body text)"
 * fallback decideRoute already has for that case.
 */
async function recognizeFromPdfPaths(pdfPaths, routes) {
  const transcriptChunks = [];
  const extraReadings = [];
  for (const pdfPath of pdfPaths) {
    const buffer = await fs.promises.readFile(pdfPath);
    const filename = path.basename(pdfPath);
    const pages = await transcribePages(buffer, filename, path.basename(pdfPath, path.extname(pdfPath)));
    for (const page of pages) pushPage(transcriptChunks, extraReadings, filename, page);
  }

  return recognizeFromTranscripts(transcriptChunks, '', routes, extraReadings);
}

// Deliberately does NOT fire for MANUAL_REVIEW — that outcome means a route DID match
// (just at low confidence, or a schema-validation failure), so it's still "our job", just
// needs a human look, not a "we don't handle this, contact CS" message. dedupeKey is the
// LLM's own reason text: a genuinely different resubmission (different content) gets its
// own email; an identical no-op reprocess doesn't re-send.
async function queueSubmissionNotRecognizedEmail(transaction, caseId, reason) {
  await queueDedupedTask(transaction, { caseId, taskType: 'SUBMISSION_NOT_RECOGNIZED', dedupeKey: reason || null, payload: {} });
}

async function persistOutcome(caseRecord, outcome) {
  return sequelize.transaction(async (transaction) => {
    const prevStatus = caseRecord.currentStatus;
    await Case.update(
      { currentStatus: outcome.outcome, recognizedType: outcome.recognizedType, extractedFields: outcome.extractedFields },
      { where: { id: caseRecord.id }, transaction }
    );
    await logEvent(transaction, {
      caseId: caseRecord.id,
      prevStatus,
      newStatus: outcome.outcome,
      reasonCode: outcome.reasonCode,
      message: outcome.message,
    });

    if (outcome.outcome === 'NOT_RECOGNIZED') {
      await queueSubmissionNotRecognizedEmail(transaction, caseRecord.id, outcome.message);
    }
    // Claim-received acknowledgement, as soon as the email is recognised as a claim (17/09
    // meeting, action 6) — not after the document check. dedupeKey null: once per case, so a
    // reply that is recognised again doesn't re-send it. Task type keeps its old name
    // (DOCUMENT_COMPLETE_ACK) — it's in the ulink_email_tasks check constraint.
    if (outcome.outcome === 'RECOGNIZED') {
      await queueDedupedTask(transaction, { caseId: caseRecord.id, taskType: 'DOCUMENT_COMPLETE_ACK', dedupeKey: null, payload: {} });
    }
  });
}

async function run() {
  const routes = await getEnabledRoutes();
  if (routes.length === 0) {
    return { processed: 0, errors: [{ caseId: null, error: 'No enabled claim routes configured (ulink_claim_routes)' }] };
  }

  const cases = await Case.findAll({
    where: { currentStatus: 'READY_FOR_DOCUMENT_READING' },
    limit: config.claimRecognition.batchLimit,
    order: [['createdAt', 'ASC']],
  });

  const results = [];
  for (const caseRecord of cases) {
    try {
      const outcome = await forCase(caseRecord.id, 'claim-recognition', () => recognizeCase(caseRecord, routes)); // AI call log: this case
      if (outcome.skipped) {
        results.push({ caseId: outcome.caseId, ok: true, skipped: true, reason: outcome.reason });
        continue;
      }
      await persistOutcome(caseRecord, outcome);
      results.push({ caseId: outcome.caseId, ok: true, outcome: outcome.outcome });
    } catch (error) {
      results.push({ caseId: caseRecord.id, ok: false, error: error.message });
    }
  }

  const processed = results.filter((r) => r.ok).length;
  const errors = results.filter((r) => !r.ok).map((r) => ({ caseId: r.caseId, error: r.error }));
  return { processed, errors };
}

module.exports = {
  run,
  recognizeCase,
  recognizeFromPdfPaths,
  recognizeFromTranscripts,
  decideRoute,
  extractFields,
  transcribePages,
  readStoredPages,
  readReplyPages,
  memberCheckPassed,
  keepDecided,
  pushPage,
  dedupeInvoiceItems,
  normalizeClaimantDob,
  fillAccountNumberFromText,
  dropOutOfRangeEvidence,
  withoutBadDocumentList,
  fieldEvidenceList,
  mentionsBillLikeDocument,
};
