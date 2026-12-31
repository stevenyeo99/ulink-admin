// A customer's reply with documents (Freshdesk feedback 2026-12-28, Phase 4): only the new pages are read and added to
// the case; staff corrections stay; a new voucher or a different value waits for a person.
jest.mock('../modules/claim-recognition/rasterize', () => ({
  preparePageImages: jest.fn(async () => ({ pages: [{ pageNumber: 1, filePath: __filename }], cleanup: async () => {} })),
}));
jest.mock('../modules/claim-recognition/llmClient', () => ({
  ...jest.requireActual('../modules/claim-recognition/llmClient'), transcribePage: jest.fn(async () => 'page text'), synthesizeJson: jest.fn(),
}));
jest.mock('../modules/claim-recognition/sidewaysPage', () => ({ turnedReading: jest.fn(async () => null), ORIENTATION_PROMPT: 'which way up' }));
jest.mock('../modules/ai-feedback/memory', () => ({ pastCorrectionNotes: jest.fn(async () => ({ block: null, learnedFrom: [] })) }));
jest.mock('../modules/shared/gatherAttachments', () => ({ gatherAttachments: jest.fn() }));
const mockStored = new Map();
jest.mock('../storage', () => ({
  getStorageAdapter: () => ({
    get: async (ref) => { if (!mockStored.has(ref)) throw new Error(`ENOENT ${ref}`); return mockStored.get(ref); },
    put: async (ref, bytes) => { mockStored.set(ref, bytes); return { storageRef: ref }; },
  }),
}));

const { transcribePage, synthesizeJson } = require('../modules/claim-recognition/llmClient');
const { gatherAttachments } = require('../modules/shared/gatherAttachments');
const { CaseEvent, EmailMessage } = require('../db/models');
const { mergeReading, keepDecided } = require('../modules/claim-recognition/replyMerge');
const { readStoredPages, recognizeCase } = require('../modules/claim-recognition/service');
const { getStorageAdapter } = require('../storage');
const { replyDifferencesCheck, evaluateDocumentChecks } = require('../modules/document-checking/checklist');
const { personDecides } = require('../modules/document-checking/holdForReview');
const { correctionOptions, applyVerdicts, applyCorrection } = require('../modules/ai-feedback/corrections');
const { rememberedMatch } = require('../modules/document-checking/identityJudgment');

const PAGE = 'reply/new.pdf - page 1';
const voucher = (over = {}) => ({
  date: '2026-10-08', subtotal: 200000, voucher_type: 'optical', legible: true, patient_name: null, hospital_or_clinic_name: 'Rainbow Optical',
  has_itemized_breakdown: true, has_vitamin_or_supplement: false, has_clinic_stamp_or_doctor_signature: false, evidence: { confidence: 0.9, reason: 'r', page: 'a.pdf - page 4' }, ...over,
});
const verdict = (item) => ({ kind: 'verdict', item, corrected: true, by: 'Aye', reason: 'the shop name only', wrongStep: 'check', aiValue: false });
const claim = (over = {}) => ({
  claimant: { claimant_name: 'Phyo Phyo Han', claimant_dob: '2003-11-22', claimant_nrc_passport: null },
  policy: { policy_no: 'P1' },
  claim: { appointment_date: '2026-10-08', accident_date: null, total_claim_amount: 200000 },
  medical: { hospital_or_clinic_name: 'Rainbow optical', detail_of_illness_injury: 'Glasses', full_description_of_treatment: 'Glasses' },
  bank: { bank_name: 'AYA bank', bank_account_name: 'Phyo Phyo Han', bank_account_number: '3571050036770244' },
  medical_record: { present: true, legible: true, patient_name: 'Phyo Phyo Han', doctor_name: null, hospital_or_clinic_name: 'Test Eye Clinic', date: '2026-10-08', diagnosis_or_treatment: 'Myopia' },
  invoices: { present: true, items: [voucher()] },
  delegation_letter: { present: false },
  documents_present: { has_bill_photo: true, has_medical_record_photo: false },
  document_list: [{ page: 'a.pdf - page 3', kind: 'eye_test_slip', date: null, confidence: 0.9 }],
  field_evidence: [{ field: 'medical_record.date', confidence: 0.8, page: 'a.pdf - page 3' }],
  corrections: [verdict('HOSPITAL_NAME_INCONSISTENT'), { kind: 'value', item: 'invoices.items.0.date', corrected: '2026-10-08' }],
  askCustomer: { codes: ['EYE_TEST_SLIP_UNDATED'] },
  ...over,
});
const nothing = () => ({
  claimant: { claimant_name: null }, policy: { policy_no: null }, claim: { total_claim_amount: null }, medical: { hospital_or_clinic_name: null }, bank: { bank_name: null },
  medical_record: { present: false }, invoices: { present: false, items: [] }, delegation_letter: { present: false }, documents_present: {}, field_evidence: [],
});
const reading = (kind, over = {}, date = '2026-10-08') => ({ ...nothing(), document_list: [{ page: PAGE, kind, date, confidence: 1 }], ...over });
const merge = (previous, read, openCodes = []) => mergeReading(previous, read, { pages: [PAGE], openCodes });

describe('the merge', () => {
  it('a dated eye test slip answers the request; its date never replaces another record\'s; the staff corrections stay and the old request ends', () => {
    const before = claim();
    expect(evaluateDocumentChecks(before).issues).toContain('Need to fill treatment date in the eye test record');
    const { fields, differences, vouchersAdded } = merge(before, reading('eye_test_slip', { medical_record: { present: true, legible: true, date: '2026-10-08', patient_name: 'PHYO PHYO HAN' } }), ['EYE_TEST_SLIP_UNDATED']);
    expect(evaluateDocumentChecks(fields).issues).not.toContain('Need to fill treatment date in the eye test record');
    expect(fields.corrections).toEqual(before.corrections);
    expect(fields.askCustomer).toBeUndefined();
    expect(fields.document_list).toHaveLength(2);
    expect([differences, vouchersAdded, replyDifferencesCheck(fields)]).toEqual([[], 0, null]);
    expect(before.askCustomer).toBeDefined(); // the input is not changed
  });

  it('a value behind an open check is replaced, with its evidence, and a Mark OK on a check that used it ends', () => {
    const before = claim({ corrections: [verdict('INVOICE_DATE_INCONSISTENT'), verdict('HOSPITAL_NAME_INCONSISTENT')] });
    const { fields, changed, differences } = merge(before, reading('eye_test_slip', { medical_record: { present: true, date: '2026-10-10' }, field_evidence: [{ field: 'medical_record.date', confidence: 1, page: PAGE }] }), ['TREATMENT_DATE_INCONSISTENT']);
    expect(fields.medical_record.date).toBe('2026-10-10');
    expect(fields.field_evidence).toEqual([{ field: 'medical_record.date', confidence: 1, page: PAGE }]);
    expect(fields.corrections.map((c) => c.item)).toEqual(['HOSPITAL_NAME_INCONSISTENT']);
    expect([changed, differences]).toEqual([['medical_record.date'], []]);
  });

  it("a new note's date brings its own diagnosis text; without a new date, or a text on the page, the old one stays", () => {
    const note = (over) => reading('consultation_note', { medical_record: { present: true, date: '2026-10-10', diagnosis_or_treatment: 'Conjunctivitis', ...over } });
    const text = (read) => merge(claim(), read, ['TREATMENT_DATE_INCONSISTENT']).fields.medical_record.diagnosis_or_treatment;
    expect(text(note())).toBe('Conjunctivitis');
    expect(text(note({ diagnosis_or_treatment: null }))).toBe('Myopia');
    expect(text(note({ date: '2026-10-08' }))).toBe('Myopia');
  });

  it('a text that was not on the medical pages gives way to a new note\'s, and the mark goes with the text', () => {
    const marked = claim();
    marked.medical_record.note_not_on_page = true;
    const note = (over) => reading('consultation_note', { medical_record: { present: true, date: '2026-10-08', diagnosis_or_treatment: 'Conjunctivitis', ...over } });
    expect(merge(marked, note()).fields.medical_record).toMatchObject({ diagnosis_or_treatment: 'Conjunctivitis', note_not_on_page: false });
    expect(merge(marked, note()).differences).toEqual([]);
    // A note of another visit does not decide this claim's code: the old text and its mark stay.
    expect(merge(marked, note({ date: '2026-06-01' })).fields.medical_record).toMatchObject({ diagnosis_or_treatment: 'Myopia', note_not_on_page: true });
    expect(merge(marked, note({ diagnosis_or_treatment: null })).fields.medical_record).toMatchObject({ diagnosis_or_treatment: 'Myopia', note_not_on_page: true });
    const newDate = note({ date: '2026-10-10', note_not_on_page: true });
    expect(merge(claim(), newDate, ['TREATMENT_DATE_INCONSISTENT']).fields.medical_record.note_not_on_page).toBe(true);
  });

  it('a value nobody asked for, or one a person corrected, is kept and the difference listed', () => {
    const read = reading('consultation_note', { medical_record: { present: true, date: '2026-10-12' } });
    expect(merge(claim(), read).differences).toMatchObject([{ item: 'medical_record.date', kept: '2026-10-08', read: '2026-10-12', page: PAGE }]);
    const corrected = claim({ corrections: [{ kind: 'value', item: 'medical_record.date', corrected: '2026-10-08' }] });
    expect(merge(claim(), read, ['EYE_TEST_SLIP_UNDATED']).differences).toHaveLength(1);
    const none = merge(claim({ ...corrected, medical_record: { present: false, date: '2026-10-08' } }), read);
    expect([none.fields.medical_record.date, none.differences.length]).toEqual(['2026-10-08', 1]);
    const { fields } = merge(corrected, read, ['TREATMENT_DATE_INCONSISTENT']);
    expect(fields.medical_record.date).toBe('2026-10-08');
    expect(fields.replyDifferences).toHaveLength(1);
  });

  it('a bank account is never replaced without a person, even when it was asked for; an empty value is filled', () => {
    const read = reading('bank_or_id_document', { bank: { bank_account_number: '1111 2222 3333' }, claimant: { claimant_nrc_passport: '12/MABANA(N)207084' } });
    const { fields, changed } = merge(claim(), read, ['MISSING_BANK_INFO', 'DELEGATION_LETTER_REQUIRED']);
    expect(fields.bank.bank_account_number).toBe('3571050036770244');
    expect(fields.replyDifferences.map((d) => d.item)).toEqual(['bank.bank_account_number']);
    expect(changed).toEqual(['claimant.claimant_nrc_passport']);
    expect(merge(claim(), reading('bank_or_id_document', { bank: { bank_account_number: '3571-0500-3677-0244', bank_name: 'AYA BANK' } })).differences).toEqual([]);
  });

  it("claim form values on another page are not compared (a receipt's total is not the claimed amount)", () => {
    expect(merge(claim(), reading('voucher', { claim: { total_claim_amount: 5000 } })).differences).toEqual([]);
    expect(merge(claim(), reading('claim_form', { claim: { total_claim_amount: 5000 } })).differences).toHaveLength(1);
    expect(merge(claim(), reading('claim_form', { claim: { total_claim_amount: 5000 } }), ['VOUCHER_AMOUNT_MISMATCH']).fields.claim.total_claim_amount).toBe(5000);
  });

  it('a new voucher is added and marked; the same voucher again completes the first; one like a removed one is shown', () => {
    const added = merge(claim(), reading('voucher', { invoices: { present: true, items: [voucher({ subtotal: 30000, date: '2026-10-09' })] } }));
    expect(added.fields.invoices.items).toHaveLength(2);
    expect([added.vouchersAdded, added.changed]).toEqual([1, ['invoices.items.1.subtotal']]);
    expect(added.fields.corrections.map((c) => c.item)).toEqual(['invoices.items.0.date']); // the hospital check compares vouchers

    const again = merge(claim(), reading('voucher', { invoices: { present: true, items: [voucher({ date: null, has_clinic_stamp_or_doctor_signature: true })] } }));
    expect(again.fields.invoices.items).toMatchObject([{ date: '2026-10-08', has_clinic_stamp_or_doctor_signature: true, evidence: { page: 'a.pdf - page 4' } }]);
    expect([again.vouchersAdded, again.changed]).toEqual([0, []]);

    const removed = claim({ invoices: { present: true, items: [voucher()], removed: [{ voucher: 1, item: voucher({ subtotal: 30000 }) }] } });
    expect(merge(removed, reading('voucher', { invoices: { present: true, items: [voucher({ subtotal: 30000 })] } })).vouchersAdded).toBe(1);
  });

  it('the first vouchers and the first medical record are what was asked for: no stop', () => {
    const { fields } = merge(claim({ invoices: { present: false, items: [] }, medical_record: { present: false } }),
      reading('voucher', { invoices: { present: true, items: [voucher()] }, medical_record: { present: true, date: '2026-10-08' } }), ['MISSING_VOUCHER', 'NO_MEDICAL_REPORT']);
    expect(fields.invoices).toMatchObject({ present: true, items: [{ subtotal: 200000 }] });
    expect(fields.medical_record).toMatchObject({ present: true, date: '2026-10-08' });
    expect(replyDifferencesCheck(fields)).toBeNull();
  });

  it('a new page the AI did not list, or a medical page not read as one: null, so the whole claim is read again', () => {
    expect(merge(claim(), { ...nothing(), document_list: [] })).toBeNull();
    expect(merge(claim(), reading('eye_test_slip'))).toBeNull(); // a medical page with no medical record read
    const undated = merge(claim(), reading('eye_test_slip', {}, null)); // sent again without a date: still asked for
    expect(evaluateDocumentChecks(undated.fields).issues).toContain('Need to fill treatment date in the eye test record');
  });
});

describe('the merge, from the code review', () => {
  const vouchers = (item) => reading('voucher', { invoices: { present: true, items: [voucher(item)] } });
  it('two new pages with one name: the whole claim is read again', () => {
    expect(mergeReading(claim(), reading('voucher'), { pages: [PAGE, PAGE] })).toBeNull();
  });
  it('an empty form value is filled from a claim form only', () => {
    const before = claim({ claim: { total_claim_amount: null } });
    expect(merge(before, reading('voucher', { claim: { total_claim_amount: 5000 } })).fields.claim.total_claim_amount).toBeNull();
    expect(merge(before, reading('claim_form', { claim: { total_claim_amount: 5000 } })).fields.claim.total_claim_amount).toBe(5000);
  });
  it('a new form: another type of patient is listed and can be revised; another yes / no answer reads all again', () => {
    const before = claim({ claim: { type_of_patient: 'Outpatient', treatment_outside_myanmar: false } });
    const { fields } = merge(before, reading('claim_form', { claim: { type_of_patient: 'Inpatient' } }));
    const line = replyDifferencesCheck(fields);
    expect(line.editItems).toEqual(['claim.type_of_patient']);
    expect(correctionOptions(fields, { checklist: [line] }).find((o) => o.item === 'claim.type_of_patient')).toMatchObject({ type: 'text', current: 'Outpatient' });
    expect(merge(before, reading('claim_form', { claim: { treatment_outside_myanmar: true } }))).toBeNull();
  });
  it('a clear copy takes the place of the one unreadable voucher, and a person sees it', () => {
    const { fields } = merge(claim({ corrections: [], invoices: { present: true, items: [voucher({ subtotal: null, legible: false })] } }), vouchers(), ['UNCLEAR_VOUCHER']);
    expect(fields.invoices.items).toMatchObject([{ subtotal: 200000, legible: true }]);
    expect(replyDifferencesCheck(fields).note).toContain('takes the place of a voucher that could not be read');
  });
  it('the same voucher with another year: taken when its date was asked for, else listed', () => {
    const before = claim({ corrections: [], invoices: { present: true, items: [voucher({ date: '2024-10-08' })] } });
    expect(merge(before, vouchers(), ['INVOICE_DATE_INCONSISTENT'])).toMatchObject({ fields: { invoices: { items: [{ date: '2026-10-08' }] } }, differences: [] });
    expect(merge(before, vouchers()).differences).toMatchObject([{ item: 'invoices.items.0.date', kept: '2024-10-08', read: '2026-10-08' }]);
  });
  it('a name read on a known voucher ends the Mark OK that did not see it', () => {
    const before = claim({ invoices: { present: true, items: [voucher({ hospital_or_clinic_name: null })] } });
    expect(merge(before, vouchers()).fields.corrections.map((c) => c.item)).toEqual(['invoices.items.0.date']);
  });
  it('one dated slip for two undated ones: a person confirms', () => {
    const slip = claim().document_list[0];
    const { fields } = merge(claim({ document_list: [slip, { ...slip, page: 'a.pdf - page 7' }] }), reading('eye_test_slip', { medical_record: { present: true, date: '2026-10-08' } }));
    expect(replyDifferencesCheck(fields).note).toContain('1 with a date came for 2 without one');
  });
  it('an empty payee is filled from a clear letter', () => {
    const { fields, differences } = merge(claim({ delegation_letter: { present: true, authorized_payee_name: null } }), reading('delegation_letter', { delegation_letter: { present: true, authorized_payee_name: 'Mg Mg' } }));
    expect([fields.delegation_letter.authorized_payee_name, differences]).toEqual(['Mg Mg', []]);
  });
  it('the whole claim read again: bank and corrected values keep their old value, a new voucher is marked', () => {
    const before = claim({ corrections: [{ kind: 'value', item: 'medical_record.date', corrected: '2026-10-08' }, verdict('HOSPITAL_NAME_INCONSISTENT')] });
    const again = claim({ corrections: undefined, bank: { bank_account_number: '999888' }, medical_record: { present: true, date: '2026-10-12' }, invoices: { present: true, items: [voucher(), voucher({ subtotal: 5 })] } });
    const fields = keepDecided(before, again);
    expect(fields).toMatchObject({ bank: { bank_account_number: '3571050036770244' }, medical_record: { date: '2026-10-08' } });
    expect(fields.replyDifferences.map((d) => d.item)).toEqual(['bank.bank_account_number', 'medical_record.date']);
    expect(fields.corrections.map((c) => c.item)).toEqual(['medical_record.date']);
    expect(fields.invoices.items.map((i) => Boolean(i.fromReply))).toEqual([false, true]);
  });
});

describe('the stop for a person', () => {
  const { fields } = merge(claim(), reading('voucher', { invoices: { present: true, items: [voucher({ subtotal: 30000, date: '2026-10-09' })] }, bank: { bank_account_number: '999888' } }));
  const line = replyDifferencesCheck(fields);

  it('shows both values and the new voucher, and holds the case', () => {
    expect(line.note).toContain('Account number: the claim has "3571050036770244", the new documents show "999888"');
    expect(line.note).toContain('Voucher 2 (30,000, 2026-10-09) is new');
    expect(personDecides({ checklist: [line] })).toBe(true);
    expect(line.editItems).toEqual(['bank.bank_account_number', 'invoices.items.1.subtotal']);
  });

  it('Mark OK settles these differences only', () => {
    const option = correctionOptions(fields, { checklist: [line] }).find((o) => o.item === 'REPLY_DIFFERENCES');
    expect(option).toMatchObject({ current: false, covers: line.covers });
    const marked = { ...verdict('REPLY_DIFFERENCES'), covers: option.covers };
    const result = (l) => applyVerdicts({ issues: [], details: [], flags: [], checklist: [l] }, [marked]);
    expect(personDecides(result(line))).toBe(false);
    expect(personDecides(result({ ...line, covers: [...line.covers, 'voucher 1'] }))).toBe(true);
    // One difference revised and the rest marked OK, in one save.
    expect(personDecides(result({ ...line, covers: line.covers.slice(1) }))).toBe(false);
    // The next reply starts clean.
    const next = merge({ ...fields, corrections: [marked] }, reading('other'));
    expect(replyDifferencesCheck(next.fields)).toBeNull();
  });

  it('a revised value and a removed voucher settle themselves; an open one is still there after the next reply', () => {
    const by = { by: 'Aye', reason: 'the bank book is right', wrongStep: 'reading', at: 'now' };
    const revised = applyCorrection(fields, { ...by, kind: 'value', item: 'bank.bank_account_number', corrected: '999888' });
    const done = applyCorrection(revised, { ...by, kind: 'value', item: 'invoices.items.1.remove', corrected: true });
    expect(replyDifferencesCheck(done)).toBeNull();
    expect(replyDifferencesCheck(merge(fields, reading('other')).fields).covers).toEqual(line.covers);
  });
});

describe('saved page readings', () => {
  const file = { storageRef: 'f1', filename: 'f1.pdf', label: 'f1' };
  beforeEach(() => { mockStored.clear(); mockStored.set('f1', Buffer.from('one')); transcribePage.mockClear(); });

  it('reused for the same document, never on a first reading, and not for a changed document', async () => {
    const storage = getStorageAdapter();
    const first = await readStoredPages(storage, file, { reuse: true });
    expect(await readStoredPages(storage, file, { reuse: true })).toEqual(first);
    expect(transcribePage).toHaveBeenCalledTimes(1);
    await readStoredPages(storage, file);
    mockStored.set('f1', Buffer.from('two'));
    await readStoredPages(storage, file, { reuse: true });
    mockStored.set('f1.pages.json', Buffer.from('{broken'));
    await readStoredPages(storage, file, { reuse: true });
    expect(transcribePage).toHaveBeenCalledTimes(4);
  });

  it('read again when the dates on a photo were not read the last time', async () => {
    const storage = getStorageAdapter();
    await readStoredPages(storage, file);
    const saved = JSON.parse(mockStored.get('f1.pages.json').toString());
    saved.pages[0].dates = false;
    mockStored.set('f1.pages.json', Buffer.from(JSON.stringify(saved)));
    await readStoredPages(storage, file, { reuse: true });
    expect(transcribePage).toHaveBeenCalledTimes(2);
  });
});

describe('an email case', () => {
  const route = { routeKey: 'r', extractionSchema: { type: 'object', properties: { document_list: { type: 'array' } } } };
  const attachments = ['a1', 'a2'].map((id) => ({ id, storageRef: id, originalFilename: `${id}.jpg` }));
  const caseRecord = (over) => ({ id: 'c1', recognizedType: 'r', extractedFields: claim({ documentsRead: ['a1'] }), documentCheckResult: { checklist: [{ code: 'EYE_TEST_SLIP_UNDATED', passed: false }] }, ...over });
  const lastCheck = (blockName) => jest.spyOn(CaseEvent, 'findOne').mockResolvedValue({ blockName });

  beforeEach(async () => {
    mockStored.clear();
    attachments.forEach((a) => mockStored.set(a.id, Buffer.from(a.id)));
    gatherAttachments.mockResolvedValue(attachments);
    jest.spyOn(EmailMessage, 'findAll').mockResolvedValue([]);
    await readStoredPages(getStorageAdapter(), { storageRef: 'a1', filename: 'a1.jpg', label: 'a1' });
    transcribePage.mockClear();
    synthesizeJson.mockReset().mockResolvedValue({ ...reading('eye_test_slip', { medical_record: { present: true, date: '2026-10-08' } }), document_list: [{ page: 'a2.jpg - page 1', kind: 'eye_test_slip', date: '2026-10-08' }] });
  });
  afterEach(() => jest.restoreAllMocks());

  it('reads the new attachment only, asks no claim type, and goes on to the document check', async () => {
    lastCheck('document-checking');
    const result = await recognizeCase(caseRecord(), [route]);
    expect(transcribePage).toHaveBeenCalledTimes(1);
    expect(synthesizeJson).toHaveBeenCalledTimes(1);
    expect(synthesizeJson.mock.calls[0][0].userText).not.toContain('a1.jpg');
    expect(result).toMatchObject({ outcome: 'READY_FOR_DOCUMENT_CHECKING', recognizedType: 'r', extractedFields: { documentsRead: ['a1', 'a2'] } });
    expect(result.extractedFields.corrections).toHaveLength(2);
  });

  it('reads all again at a member stop; goes to the member check when a value it compares changed', async () => {
    lastCheck('member-verification');
    synthesizeJson.mockImplementation(async ({ label }) => (label === 'route-decision' ? { reason: 'x', route: 'r', confidence: 1 } : reading('other', { bank: { bank_account_number: '999888' } })));
    const stopped = await recognizeCase(caseRecord(), [route]);
    expect([stopped.outcome, stopped.extractedFields.bank.bank_account_number]).toEqual(['RECOGNIZED', '999888']);
    lastCheck('document-checking');
    synthesizeJson.mockResolvedValue({ ...reading('bank_or_id_document', { claimant: { claimant_nrc_passport: '12/MABANA(N)207084' } }), document_list: [{ page: 'a2.jpg - page 1', kind: 'bank_or_id_document', date: null }] });
    expect((await recognizeCase(caseRecord(), [route])).outcome).toBe('RECOGNIZED');
  });

  it('an older case, or a page the AI did not list: the whole claim is read, with the saved pages', async () => {
    lastCheck('document-checking');
    synthesizeJson.mockImplementation(async ({ label }) => (label === 'route-decision' ? { reason: 'x', route: 'r', confidence: 1 } : reading('other')));
    const result = await recognizeCase(caseRecord(), [route]);
    expect(transcribePage).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({ outcome: 'RECOGNIZED', extractedFields: { documentsRead: ['a1', 'a2'] } });
    expect(synthesizeJson.mock.calls.at(-1)[0].userText).toContain('a1.jpg');
    expect((await recognizeCase(caseRecord({ extractedFields: claim() }), [route])).extractedFields.corrections).toBeUndefined(); // only Mark OK and voucher corrections: they end
  });
});

it('the same two names are not asked again; a changed name is', async () => {
  const ask = jest.fn(async () => ({ consistent: true, confidence: 0.9, reason: 'same' }));
  const first = rememberedMatch(undefined, ask);
  await first.match('A', 'B');
  const second = rememberedMatch(first.comparisons, ask);
  expect(await second.match('A', 'B')).toMatchObject({ consistent: true });
  await second.match('A', 'C');
  expect(ask).toHaveBeenCalledTimes(2);
  expect(second.comparisons).toHaveLength(2);
});
