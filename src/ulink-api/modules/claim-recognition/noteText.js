const { hasBurmese } = require('../ias-claim-preparation/medicalTranslation');

// Whether the doctor's note text the AI saved is really on the medical pages (AYA-CL-26041363, 2026-12-31: the note is
// hard to read, and the AI saved the prompt's example once, the claim form's treatment text another time). That text
// decides the ICD-10 code, so one that is not on those pages is not used: a person reads the note
// (ias-claim-preparation).
// Never the note: the claim form, the cover of the patient's book. No note either, unless the AI took the medical record
// date from that page (a receipt and a note on one photo): the rest.
const FORM_OR_COVER = new Set(['claim_form', 'medical_book_cover']);
const OTHER_PAPERS = new Set(['voucher', 'itemized_invoice', 'bank_or_id_document', 'delegation_letter']);
// The claim form's own labels: a form page the AI left out of its page list, or listed as "other".
const FORM_LABELS = /detail of illness|full description of treatment|claim notification form|claim submission/i;
// Half of the words: a reading fixes some spelling. On 40 readings of six UAT cases the wrong notes had 20% or less of
// their words on the pages, the right ones well over half.
// ponytail: words are compared as written; a fuzzy match if misspelled but right notes stop too often.
const MIN_FOUND = 0.5;

// Without the page reader's doubt marks ("Rhini[?]tis") and its word for what it could not read.
const clean = (text) => String(text).normalize('NFC').toLowerCase().replace(/\[\?\]/g, '').replace(/\bunclear\b/g, ' ');
// Words of 2 letters or more; numbers left out (a dose or a date is on many pages).
const wordsOf = (text) => clean(text).match(/[\p{L}\p{M}]{2,}/gu) || [];
// Burmese has no spaces between words: pieces of up to 4 characters, looked for anywhere in the page text.
const piecesOf = (word) => (hasBurmese(word) ? Array.from({ length: Math.max(word.length - 3, 1) }, (_, i) => word.slice(i, i + 4)) : [word]);

const label = (page) => String(page).trim().replace(/^\[|\]$/g, '');
const pageOf = (text) => /^\[(.+? - page \d+)\]/.exec(text)?.[1] ?? null;

// The labels of the pages that are not the note. Two files of one name share a label: left out only when all of it is.
function otherPages(fields, transcriptChunks) {
  const datePage = (Array.isArray(fields.field_evidence) ? fields.field_evidence : []).find((e) => e.field === 'medical_record.date')?.page;
  const kinds = new Map();
  for (const d of fields.document_list || []) if (d.page) kinds.set(label(d.page), [...(kinds.get(label(d.page)) || []), d.kind]);
  const isOther = (page, text) => {
    const listed = kinds.get(page) || [];
    if (listed.every((kind) => kind === 'other')) return FORM_LABELS.test(text); // also a page that is not listed
    return listed.every((kind) => FORM_OR_COVER.has(kind) || (OTHER_PAPERS.has(kind) && !(datePage && label(datePage) === page)));
  };
  return new Set(transcriptChunks.filter((text) => isOther(pageOf(text), text)).map(pageOf));
}

/** The share (0–1) of the note text's words on the medical pages (page texts and extra readings); null: no text. */
function noteFoundOnPages(fields, transcriptChunks, extraReadings = []) {
  const record = fields?.medical_record;
  if (record?.present !== true || !record.diagnosis_or_treatment?.trim()) return null;
  const pieces = [...new Set(wordsOf(record.diagnosis_or_treatment).flatMap(piecesOf))];
  if (!pieces.length) return 0;
  const others = otherPages(fields, transcriptChunks);
  const pages = [...transcriptChunks, ...extraReadings].filter((text) => !others.has(pageOf(text)));
  const words = new Set(pages.flatMap(wordsOf));
  const text = pages.map(clean).join('\n');
  return pieces.filter((piece) => (hasBurmese(piece) ? text.includes(piece) : words.has(piece))).length / pieces.length;
}

/** Marks a note text that is not on the medical pages: medical_record.note_not_on_page (the text stays on the case). */
function checkNoteText(fields, transcriptChunks, extraReadings) {
  const found = noteFoundOnPages(fields, transcriptChunks, extraReadings);
  return found !== null && found < MIN_FOUND ? { ...fields, medical_record: { ...fields.medical_record, note_not_on_page: true } } : fields;
}

module.exports = { checkNoteText, noteFoundOnPages };
