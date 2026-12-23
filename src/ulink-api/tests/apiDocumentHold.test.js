// Every request to the customer for documents waits for a person (owner, 2026-12-14; was the switch
// "hold the missing-documents email when the AI is unsure") — API cases: an incomplete case waits at
// API_DOCUMENTS_REVIEW (no customer email, no suspended revision yet); overridden, it is revised as complete.

// A reviewer's own lines (SYSTEM_4 E4-28): none open — no database here.
jest.mock('../modules/case-requests/requests', () => ({ ...jest.requireActual('../modules/case-requests/requests'), openRequests: jest.fn(async () => []) }));
jest.mock('../modules/document-checking/service', () => ({ ...jest.requireActual('../modules/document-checking/service'), checkCase: jest.fn() }));
jest.mock('../modules/settings/settings', () => ({ getSettings: jest.fn(), lastReadSettings: () => ({ aiConfidenceThreshold: 0.7 }) }));
jest.mock('../modules/ias-claim-preparation/service', () => ({ checkCase: jest.fn() }));

const documentChecking = require('../modules/document-checking/service');
const { getSettings } = require('../modules/settings/settings');
const iasPreparation = require('../modules/ias-claim-preparation/service');
const { job: documentJob } = require('../modules/api-document-checking/service');
const { job: preparationJob } = require('../modules/api-claim-preparation/service');

const caseRecord = { id: 'case-1', source: 'API', claimNo: '2609290001', createdAt: '2026-09-29T01:00:00Z' };
const input = { 'api-claim-recognition': { recognizedType: 'ayas_member_claim', extractedFields: {} } };
const incomplete = (confidence) => ({
  outcome: 'INCOMPLETE',
  result: { passed: false, issues: ['No medical report'], details: [], checklist: [{ code: 'NO_MEDICAL_REPORT', label: 'Medical report present', passed: false, confidence }] },
});

beforeEach(() => jest.clearAllMocks());

it('holds an unsure incomplete case for a person: team told, customer email kept aside', async () => {
  getSettings.mockResolvedValue({});
  documentChecking.checkCase.mockResolvedValue(incomplete(0.3));
  const result = await documentJob.process({ caseRecord, input });
  expect(result.nextStatus).toBe('API_DOCUMENTS_REVIEW');
  expect(result.output.email).toMatchObject({ taskType: 'DOCUMENTS_INCOMPLETE', audience: 'internal', payload: { held: ['Not met: Medical report present'] } });
  expect(result.output.heldEmail).toMatchObject({ taskType: 'MISSING_DOCUMENTS', audience: 'customer' });
});

it('the AI sure holds too; only a person asking the customer for every finding sends at once', async () => {
  getSettings.mockResolvedValue({});
  documentChecking.checkCase.mockResolvedValue(incomplete(0.95));
  expect(await documentJob.process({ caseRecord, input })).toMatchObject({ nextStatus: 'API_DOCUMENTS_REVIEW', output: { heldEmail: { taskType: 'MISSING_DOCUMENTS' } } });

  const asked = { 'api-claim-recognition': { recognizedType: 'ayas_member_claim', extractedFields: { askCustomer: { codes: ['NO_MEDICAL_REPORT'] } } } };
  expect(await documentJob.process({ caseRecord, input: asked })).toMatchObject({ nextStatus: 'API_INCOMPLETE', output: { email: { taskType: 'MISSING_DOCUMENTS' } } });
});

// Owner 2026-11-12 (UAT AYA-CL-26034500): only the amount check failed — on to claim preparation (no customer email),
// which stops for a person before the revise. With another finding as well, it waits at the document stop, switch or not.
const amountCheck = { code: 'VOUCHER_AMOUNT_MISMATCH', label: 'Voucher amount', passed: false, confidence: 0.99 };
// Vitamins are an information line: failed on the checklist, but not a finding that stops the check (AYA-CL-26041363).
const vitamins = { code: 'VITAMIN_OR_SUPPLEMENT', label: 'No vitamins', passed: false };
it('only an amount mismatch (vitamins aside): on to claim preparation, no customer email', async () => {
  getSettings.mockResolvedValue({});
  documentChecking.checkCase.mockResolvedValue({ outcome: 'INCOMPLETE', result: { passed: false, issues: ['Amounts differ'], details: [{ code: 'VOUCHER_AMOUNT_MISMATCH' }], checklist: [amountCheck, vitamins] } });
  expect(await documentJob.process({ caseRecord, input })).toMatchObject({ nextStatus: 'API_INCOMPLETE', output: { email: null } });
});

it('an amount mismatch with another finding waits at the document stop, whatever the confidence', async () => {
  getSettings.mockResolvedValue({});
  documentChecking.checkCase.mockResolvedValue({
    outcome: 'INCOMPLETE',
    result: { passed: false, issues: ['Amounts differ', 'No medical report'], details: [{ code: 'VOUCHER_AMOUNT_MISMATCH' }, { code: 'NO_MEDICAL_REPORT' }], checklist: [amountCheck, { code: 'NO_MEDICAL_REPORT', label: 'Medical report', passed: false, confidence: 0.95 }] },
  });
  const result = await documentJob.process({ caseRecord, input });
  expect(result.nextStatus).toBe('API_DOCUMENTS_REVIEW');
  expect(result.output.heldEmail).toMatchObject({ audience: 'customer' });
});

it('claim preparation stops for a person while the amount check is open; the revise waits', async () => {
  getSettings.mockResolvedValue({});
  iasPreparation.checkCase.mockResolvedValue({ payload: { Items: [] }, diagnosis: null, lines: [], isStp: false, claimPrepMeta: { lines: [] } });
  const result = await preparationJob.process({
    caseRecord: { ...caseRecord, currentStatus: 'API_READY_FOR_CLAIM_PREPARATION' },
    input: {
      'api-claim-intake': { clNo: '2609290001', tpaCaseNumber: 'AYA-CL-26034500' },
      'api-material-download': { documents: [] },
      'api-claim-recognition': { recognizedType: 'ayas_member_claim', extractedFields: {} },
      'api-member-verification': { iasMemberInfoResponse: {} },
      'api-document-checking': { outcome: 'INCOMPLETE', documentCheckResult: { passed: false, issues: ['Amounts differ'], details: [{ code: 'VOUCHER_AMOUNT_MISMATCH' }], checklist: [amountCheck] } },
    },
  });
  expect(result.nextStatus).toBe('API_PREPARATION_REVIEW');
  expect(result.output.claimPrepMeta.review).toMatchObject({ amount: true, diagnosis: false, vouchers: [] });
});

it('a held case a person overrode is revised as documents complete (non-STP: still suspended for JD3)', async () => {
  iasPreparation.checkCase.mockResolvedValue({ payload: { Items: [] }, diagnosis: null, lines: [], isStp: false, claimPrepMeta: {} });
  const result = await preparationJob.process({
    caseRecord: { ...caseRecord, currentStatus: 'API_DOCUMENTS_VERIFIED' },
    input: {
      'api-claim-intake': { clNo: '2609290001', tpaCaseNumber: 'AYA-CL-26031486' },
      'api-material-download': { documents: [] },
      'api-claim-recognition': { recognizedType: 'ayas_member_claim', extractedFields: {} },
      'api-member-verification': { iasMemberInfoResponse: {} },
      'api-document-checking': { outcome: 'INCOMPLETE', checkedAt: '2026-09-29T02:00:00Z', documentCheckResult: { passed: false } },
      'case-override': { from: 'API_DOCUMENTS_REVIEW', note: 'Overridden by Ops — The AI misread the documents: record on page 3' },
    },
  });
  expect(result.output.documentsComplete).toBe(true);
  expect(result.output.payload).toMatchObject({ isValidation: 'N', isSuspense: 'Y' });
  expect(preparationJob.optionalInputs).toContain('case-override');
});

it('checks an API case with the IAS case number, not the one read from the documents (AYA-CL-26016756)', async () => {
  getSettings.mockResolvedValue({});
  documentChecking.checkCase.mockResolvedValue({ outcome: 'DOCUMENT_CHECKED', result: { passed: true, issues: [], details: [], checklist: [] } });
  const read = { 'api-claim-recognition': { recognizedType: 'ayas_member_claim', extractedFields: { claim: { insurer_case_number: null, appointment_date: '2026-05-06' } } } };
  await documentJob.process({ caseRecord: { ...caseRecord, tpaCaseNumber: 'AYA-CL-26016756' }, input: read });
  expect(documentChecking.checkCase).toHaveBeenCalledWith(expect.objectContaining({
    extractedFields: { claim: { insurer_case_number: 'AYA-CL-26016756', appointment_date: '2026-05-06' } },
  }));
});

// The document stop shows the claim preparation findings too (UAT 17/11, owner 2026-11-19): a preview, nothing to IAS.
it('a held case carries the claim preparation preview; a preview that fails never stops the check', async () => {
  getSettings.mockResolvedValue({ holdUnsureDiagnosis: true, aiConfidenceThreshold: 0.7 });
  documentChecking.checkCase.mockResolvedValue(incomplete(0.3));
  const withMember = { ...input, 'api-member-verification': { iasMemberInfoResponse: { payload: {} }, memberVerifyResult: {} } };
  iasPreparation.checkCase.mockResolvedValue({ isStp: false, claimPrepMeta: { diagnosis: { pick: { diagCode: 'R69' }, defaulted: true }, lines: [] } });
  const held = await documentJob.process({ caseRecord, input: withMember });
  expect(held.nextStatus).toBe('API_DOCUMENTS_REVIEW');
  expect(held.output.preparationPreview).toMatchObject({ review: { diagnosis: true }, isStp: false, claimPrepMeta: { diagnosis: { pick: { diagCode: 'R69' } } } });

  iasPreparation.checkCase.mockRejectedValue(new Error('LM Studio is down'));
  const failed = await documentJob.process({ caseRecord, input: withMember });
  expect(failed.nextStatus).toBe('API_DOCUMENTS_REVIEW');
  expect(failed.output.preparationPreview).toEqual({ error: 'LM Studio is down' });
});
