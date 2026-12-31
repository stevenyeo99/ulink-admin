const { FIELD_LABELS, MEDICAL_KINDS, valueAt } = require('../document-checking/checklist');
const { comparePersonNames } = require('../shared/personName');

// A customer's reply with documents (Freshdesk feedback 2026-12-28, Phase 4): only the new pages are read, and their
// values are added to what the case already has, so accepted values and staff corrections stay. Pure: no I/O, no AI.
//
//   An empty value is filled. A value behind an open finding (CHECK_VALUES) is replaced: the customer was asked for it.
//   Any other value that the new pages read differently is kept, and the difference is listed (fields.replyDifferences).
//   A voucher not seen before is added and marked fromReply (its own key). Both wait for a person (checklist.js replyDifferencesCheck).

// The values each check decides on. Used twice: an open check lets the reply replace them, and a person's Mark OK on a
// check ends when one of them changes. "invoices" / "medical_record" / "delegation_letter": everything in it.
const CHECK_VALUES = {
  INCOMPLETE_CLAIM_FORM: ['medical.detail_of_illness_injury', 'medical.full_description_of_treatment'],
  MISSING_BANK_INFO: ['bank'],
  MISSING_VOUCHER: ['invoices'],
  UNCLEAR_VOUCHER: ['invoices'],
  INCORRECT_VOUCHER: ['invoices'],
  MISSING_VOUCHER_BREAKDOWN: ['invoices'],
  VOUCHER_AMOUNT_MISMATCH: ['claim.total_claim_amount', 'invoices'],
  NO_MEDICAL_REPORT: ['medical_record'],
  INCOMPLETE_MEDICAL_REPORT: ['medical_record'],
  TREATMENT_DATE_INCONSISTENT: ['claim.appointment_date', 'claim.accident_date', 'medical_record.date'],
  INVOICE_DATE_INCONSISTENT: ['medical_record.date', 'invoices'],
  PATIENT_NAME_INCONSISTENT: ['claimant.claimant_name', 'medical_record.patient_name'],
  HOSPITAL_NAME_INCONSISTENT: ['medical.hospital_or_clinic_name', 'medical_record.hospital_or_clinic_name', 'invoices'],
  INVOICE_NAME_INCONSISTENT: ['claimant.claimant_name', 'invoices'],
  DELEGATION_LETTER_REQUIRED: ['claimant.claimant_name', 'bank.bank_account_name', 'delegation_letter'],
  DELEGATION_PAYEE_INCONSISTENT: ['bank.bank_account_name', 'delegation_letter'],
};
const uses = (code, path) => (CHECK_VALUES[code] || []).some((v) => path === v || path.startsWith(`${v}.`));

// Who the claim is for and where the money goes: never replaced by a reply without a person, even when asked for.
const NEVER_REPLACED = /^(bank|claimant|policy)\./;
// The claim form's values are filled and compared only when the reply has a claim form: on another page (a receipt, a doctor's note)
// the AI's "claimed amount" or "claimant name" is not the form's. These can come from a bank book or an ID card too.
const OWN_PAGE_VALUES = new Set(['bank.bank_name', 'bank.bank_account_name', 'bank.bank_account_number', 'claimant.claimant_nrc_passport', 'claimant.claimant_dob']);
// An undated eye test slip has nothing to lose: it is still asked for.
const isMedical = (page) => MEDICAL_KINDS.has(page.kind) || (page.kind === 'eye_test_slip' && Boolean(page.date));
const FORM_SECTIONS = ['claimant', 'policy', 'claim', 'medical', 'bank'];
const PERSON_NAMES = new Set(['claimant.claimant_name', 'bank.bank_account_name', 'medical_record.patient_name']);
// Read on the claim form and used by the checks, beside the key values (FIELD_LABELS).
const FORM_LABELS = { ...FIELD_LABELS, 'claim.type_of_patient': 'Type of patient' };
// Yes / no answers of the claim form that change what the checks ask for.
const FORM_ANSWERS = ['claimant.is_claim_for_child', 'claim.treatment_outside_myanmar'];
const RECORD_LABELS = {
  'medical_record.date': FIELD_LABELS['medical_record.date'],
  'medical_record.patient_name': 'Patient name on the medical record',
  'medical_record.hospital_or_clinic_name': 'Hospital / clinic on the medical record',
  'medical_record.doctor_name': 'Doctor on the medical record',
  'medical_record.diagnosis_or_treatment': 'Diagnosis or treatment on the medical record',
};

const empty = (value) => value === null || value === undefined || value === '';
const plain = (value) => String(value).toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, '');
const sameValue = (path, a, b) => plain(a) === plain(b) || (PERSON_NAMES.has(path) && comparePersonNames(a, b) === 'same');

// The same voucher sent twice (dedupeInvoiceItems decides): the two joined, or null.
function sameVoucher(a, b) {
  const { dedupeInvoiceItems } = require('./service'); // here: service.js loads this module
  const { items } = dedupeInvoiceItems({ invoices: { items: [a, b] } }).invoices;
  return items.length === 1 ? items[0] : null;
}
const replyKey = (voucher, i) => `${voucher.evidence?.page ?? 'no page'} #${i + 1}`;
// Every date and name on a voucher, whatever the spelling.
const voucherFacts = (v) => [v.date, ...[v.patient_name, ...(v.patient_names_read || [])].map((n) => n && plain(n)).filter(Boolean).sort(), '/',
  ...[v.hospital_or_clinic_name, ...(v.hospital_names_read || [])].map((n) => n && plain(n)).filter(Boolean).sort()].filter((x, i, all) => all.indexOf(x) === i).join('|');

const settledBefore = (fields) => (fields.corrections || []).some((c) => c.item === 'REPLY_DIFFERENCES');
const personValues = (fields) => new Set((fields.corrections || []).filter((c) => c.kind === 'value').map((c) => c.item));

/**
 * previous: the case's fields now (with the staff corrections); reading: the fields read from the new pages only;
 * pages: the new pages' labels ("claim.pdf - page 2"); openCodes: the checks that failed last.
 * → { fields, changed: [item], differences: [{ item, label, kept, read, page }], vouchersAdded } — or null when a new
 * page is missing from the AI's page list or a medical page was not read as one, or when a new claim form changes a
 * yes / no answer: the caller reads the whole claim again (then keepDecided).
 */
function mergeReading(previous, reading, { pages, openCodes = [] }) {
  const listed = new Map((reading.document_list || []).map((d) => [String(d.page).trim().replace(/^\[|\]$/g, ''), d]));
  // Two files with one name in one email: their pages cannot be told apart.
  if (!pages.length || new Set(pages).size !== pages.length || pages.some((page) => !listed.has(page))) return null;
  // The AI lists a medical page and gives no medical record: its date and names would be lost, and a check on them would
  // pass with nothing to compare (tested 2026-12-29, an eye test record alone).
  const medicalPage = pages.find((page) => isMedical(listed.get(page))) ?? null;
  if (medicalPage && reading.medical_record?.present !== true) return null;

  const hasForm = pages.some((page) => listed.get(page).kind === 'claim_form');
  if (hasForm && FORM_ANSWERS.some((path) => typeof valueAt(reading, path) === 'boolean' && typeof valueAt(previous, path) === 'boolean' && valueAt(reading, path) !== valueAt(previous, path))) return null;

  const fields = structuredClone(previous);
  // The decision was for the request the customer has now answered (corrections.js requestsReleased).
  delete fields.askCustomer;
  // Differences a person already marked OK are settled; open ones stay with the new ones.
  const settled = settledBefore(fields);
  if (settled) {
    fields.corrections = fields.corrections.filter((c) => c.item !== 'REPLY_DIFFERENCES');
    fields.invoices?.items?.forEach((item) => { delete item.fromReply; delete item.replacesUnreadable; });
  }
  const byPerson = personValues(fields);
  const wanted = (path) => !byPerson.has(path) && !NEVER_REPLACED.test(path) && openCodes.some((code) => uses(code, path));
  const evidence = (path) => (reading.field_evidence || []).find((e) => e.field === path) || null;
  const changed = [];
  const differences = [];

  const take = (path) => {
    const keys = path.split('.');
    fields[keys[0]] = { ...fields[keys[0]], [keys[1]]: valueAt(reading, path) };
    const read = evidence(path);
    fields.field_evidence = [...(fields.field_evidence || []).filter((e) => e.field !== path), ...(read ? [read] : [])];
    changed.push(path);
  };
  const differs = (path, label, page) => differences.push({ item: path, label, kept: valueAt(previous, path), read: valueAt(reading, path), page: page ?? evidence(path)?.page ?? null });

  // The claim form's values.
  for (const section of FORM_SECTIONS) {
    for (const [key, read] of Object.entries(reading[section] || {})) {
      const path = `${section}.${key}`;
      const kept = valueAt(fields, path);
      if (empty(read) || !(hasForm || OWN_PAGE_VALUES.has(path))) continue;
      if (empty(kept)) take(path);
      else if (!sameValue(path, kept, read) && FORM_LABELS[path]) {
        if (wanted(path)) take(path);
        else differs(path, FORM_LABELS[path]);
      }
    }
  }

  // The medical record.
  const record = reading.medical_record;
  if (record?.present === true) {
    if (fields.medical_record?.present !== true) {
      fields.medical_record = { ...fields.medical_record, present: true };
      for (const key of Object.keys(record).filter((k) => k !== 'present')) {
        const path = `medical_record.${key}`;
        if (!byPerson.has(path)) take(path);
        else if (RECORD_LABELS[path] && !empty(record[key]) && !sameValue(path, valueAt(fields, path) ?? '', record[key])) differs(path, RECORD_LABELS[path], medicalPage);
      }
    } else {
      // The text belongs to the note whose date is saved (extract-fields.md): a new note's date brings its own text (the
      // date comes first below). A page without any (a dated eye test slip) does not erase the text already read. A text
      // that is not on the medical pages (note_not_on_page, noteText.js) gives way to a new one of the same note.
      const textPath = 'medical_record.diagnosis_or_treatment';
      const newNoteText = () => !byPerson.has(textPath) && (changed.includes('medical_record.date')
        || (fields.medical_record.note_not_on_page && (empty(record.date) || record.date === fields.medical_record.date)));
      for (const key of ['patient_name', 'doctor_name', 'hospital_or_clinic_name', 'date', 'diagnosis_or_treatment']) {
        const path = `medical_record.${key}`;
        const kept = valueAt(fields, path);
        if (empty(record[key])) continue;
        if (empty(kept) || (wanted(path) && !sameValue(path, kept, record[key])) || (path === textPath && newNoteText())) take(path);
        else if (RECORD_LABELS[path] && !sameValue(path, kept, record[key])) differs(path, RECORD_LABELS[path], medicalPage);
      }
      // The mark goes with the text.
      if (changed.includes(textPath)) fields.medical_record.note_not_on_page = record.note_not_on_page === true;
      // A clear copy of a record that could not be read.
      if (record.legible === true && fields.medical_record.legible !== true) take('medical_record.legible');
    }
  }
  // A dated eye test slip answers the request for one: the undated slip stays in the list, and is no longer asked about.
  // The same slip is often in the claim twice, but it can be two visits: with more undated slips than dated ones, a
  // person confirms.
  const datedSlips = pages.map((page) => listed.get(page)).filter((d) => d.kind === 'eye_test_slip' && d.date);
  const [datedSlip] = datedSlips;
  const undated = (fields.document_list || []).filter((d) => d.kind === 'eye_test_slip' && !d.date && !d.replacedBy);
  if (datedSlip && undated.length > datedSlips.length) {
    differences.push({
      item: 'document_list', label: 'Eye test record', page: datedSlip.page,
      text: `Eye test record: ${datedSlips.length} with a date came for ${undated.length} without one (${undated.map((d) => d.page).join(', ')}). Make sure that they are the same eye test.`,
    });
  }
  fields.document_list = [
    ...(fields.document_list || []).map((d) => (datedSlip && d.kind === 'eye_test_slip' && !d.date && !d.replacedBy ? { ...d, replacedBy: datedSlip.page } : d)),
    ...pages.map((page) => listed.get(page)),
  ];

  // The delegation letter.
  if (reading.delegation_letter?.present === true) {
    const payee = 'delegation_letter.authorized_payee_name';
    if (fields.delegation_letter?.present !== true || wanted('delegation_letter')) {
      fields.delegation_letter = reading.delegation_letter;
      changed.push('delegation_letter');
    } else if (empty(valueAt(fields, payee)) && !empty(valueAt(reading, payee))) {
      take(payee);
    } else if (!empty(valueAt(reading, payee)) && !sameValue(payee, valueAt(fields, payee), valueAt(reading, payee))) {
      differs(payee, 'Payee on the delegation letter');
    }
  }

  // The vouchers. The same voucher sent again completes the first copy. A clear copy takes the place of the one unreadable
  // voucher the customer was asked for. Any other one is new, also one like a voucher a person removed (it can be the
  // clear copy they asked for).
  const items = [...(fields.invoices?.items || [])];
  const hadVouchers = items.length > 0;
  const unreadable = items.map((item, i) => i).filter((i) => (items[i].legible === false || items[i].subtotal == null)
    && ![...byPerson].some((path) => path.startsWith(`invoices.items.${i}.`)));
  let swapAt = openCodes.includes('UNCLEAR_VOUCHER') && unreadable.length === 1 ? unreadable[0] : null;
  let vouchersAdded = 0;
  (reading.invoices?.items || []).forEach((voucher, n) => {
    const at = items.findIndex((item) => sameVoucher(item, voucher));
    if (at !== -1) {
      const kept = items[at];
      const joined = sameVoucher(kept, voucher);
      const datePath = `invoices.items.${at}.date`;
      const otherDate = kept.date && voucher.date && kept.date !== voucher.date;
      const newDate = otherDate && !byPerson.has(datePath) && openCodes.includes('INVOICE_DATE_INCONSISTENT');
      items[at] = {
        ...kept, ...joined, date: newDate ? voucher.date : kept.date ?? joined.date,
        evidence: (newDate ? voucher.evidence : kept.evidence) ?? joined.evidence,
      };
      // ponytail: the difference names the voucher by its place; removing an earlier voucher ends it.
      if (otherDate && !newDate) differences.push({ item: datePath, label: `Voucher ${at + 1} date`, kept: kept.date, read: voucher.date, page: voucher.evidence?.page ?? null });
      // The checks saw another date or name: a Mark OK ends, and the member check looks for a claim on the new date.
      if (voucherFacts(items[at]) !== voucherFacts(kept)) changed.push(datePath);
      if (at === swapAt) swapAt = null;
      return;
    }
    const swap = swapAt != null && voucher.subtotal != null && voucher.legible !== false;
    const place = swap ? swapAt : items.length;
    // The customer had sent no voucher at all: this is what was asked for, not a surprise.
    items[place] = hadVouchers ? { ...voucher, fromReply: replyKey(voucher, n), ...(swap ? { replacesUnreadable: true } : {}) } : voucher;
    if (swap) swapAt = null;
    if (hadVouchers) vouchersAdded += 1;
    changed.push(`invoices.items.${place}.subtotal`);
  });
  if (items.length) {
    const from = fields.invoices?.present === true ? fields.invoices : { ...fields.invoices, ...reading.invoices };
    fields.invoices = { ...from, present: true, items };
  }

  for (const [key, there] of Object.entries(reading.documents_present || {})) {
    if (there === true) fields.documents_present = { ...fields.documents_present, [key]: true };
  }
  if (reading.learnedFrom?.length) fields.learnedFrom = [...new Set([...(fields.learnedFrom || []), ...reading.learnedFrom])];

  // A person's Mark OK was for the values they saw: it ends when the reply changed one of them.
  if (fields.corrections) {
    fields.corrections = fields.corrections.filter((c) => c.kind !== 'verdict' || !changed.some((path) => uses(c.item, path)));
  }
  const now = new Set(differences.map((d) => d.item));
  const open = settled ? [] : (fields.replyDifferences || []).filter((d) => !now.has(d.item));
  delete fields.replyDifferences;
  if (open.length + differences.length) fields.replyDifferences = [...open, ...differences];
  return { fields, changed, differences, vouchersAdded };
}

/**
 * The whole claim was read again after a reply (mergeReading gave null): what a reply never changes without a person
 * still holds. The claimant, policy and bank values and the values a person corrected keep their old value, with the
 * new one listed; a voucher the claim did not have is marked. Corrections of vouchers and Mark OK end, as the vouchers
 * were read again.
 */
function keepDecided(previous, reading) {
  const fields = structuredClone(reading);
  const byPerson = [...personValues(previous)].filter((path) => !path.startsWith('invoices.'));
  const labels = { ...FORM_LABELS, ...RECORD_LABELS };
  const paths = new Set([...Object.keys(FIELD_LABELS).filter((path) => NEVER_REPLACED.test(path)), ...byPerson]);
  const differences = [];
  for (const path of paths) {
    const kept = valueAt(previous, path);
    const read = valueAt(reading, path);
    // A person's value keeps its own evidence, also when the AI now reads the same: they settled the doubt.
    if (empty(kept) || (read === kept && !byPerson.includes(path))) continue;
    const [section, key] = path.split('.');
    fields[section] = { ...fields[section], [key]: kept };
    const before = (previous.field_evidence || []).filter((e) => e.field === path);
    const now = (reading.field_evidence || []).find((e) => e.field === path);
    fields.field_evidence = [...(fields.field_evidence || []).filter((e) => e.field !== path), ...before];
    if (!empty(read) && !sameValue(path, kept, read)) differences.push({ item: path, label: labels[path] ?? path, kept, read, page: now?.page ?? null });
  }
  const corrections = (previous.corrections || []).filter((c) => byPerson.includes(c.item));
  if (corrections.length) fields.corrections = corrections;

  const settled = settledBefore(previous);
  const known = (previous.invoices?.items || []).filter((item) => settled || !item.fromReply);
  if (previous.invoices?.items?.length) {
    // A voucher with no amount cannot be compared: the unclear voucher check asks for it.
    fields.invoices?.items?.forEach((item, i) => {
      if (item.subtotal != null && !known.some((k) => sameVoucher(k, item))) item.fromReply = replyKey(item, i);
    });
  }
  const now = new Set(differences.map((d) => d.item));
  const open = settled ? [] : (previous.replyDifferences || []).filter((d) => !d.text && !now.has(d.item) && valueAt(fields, d.item) === d.kept);
  if (open.length + differences.length) fields.replyDifferences = [...open, ...differences];
  return fields;
}

module.exports = { mergeReading, keepDecided };
