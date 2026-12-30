// Case detail (GET /api/cases/:id): API cases get their page fields filled from their job steps;
// email cases get exactly the response they always had. Models are mocked.

jest.mock('../db/models', () => ({
  CaseRequest: { findAll: jest.fn(async () => []), update: jest.fn(async () => [0]) }, // reviewer's own lines (SYSTEM_4 E4-28): none
  CaseClaim: { findByPk: jest.fn(async () => null), findAll: jest.fn(async () => []), destroy: jest.fn() },
  Case: { findByPk: jest.fn() },
  CaseEvent: { findAll: jest.fn(async () => [{ id: 'ev-1' }]) },
  CaseDocument: { findAll: jest.fn(async () => []) },
  ApiCaseStep: { findAll: jest.fn() },
  AiFeedback: { findAll: jest.fn(async () => []) },
  Setting: { findAll: jest.fn(async () => []) },
  EmailThread: {},
  EmailMessage: {},
  EmailAttachment: {},
}));

const { Case, ApiCaseStep } = require('../db/models');
const { getCase } = require('../controllers/cases/casesController');
const { apiCaseView } = require('../modules/api-pipeline/caseView');

const step = (job, output, createdAt, status = 'DONE', input = null) => ({ job, status, output, input, createdAt: new Date(createdAt) });

describe('apiCaseView', () => {
  it("maps each job's latest DONE output to the case fields the page reads", () => {
    const view = apiCaseView([
      step('api-claim-recognition', { recognizedType: 'ayas_member_claim', extractedFields: { v: 1 } }, '2026-09-24T00:30Z'),
      step('api-claim-recognition', { recognizedType: 'ayas_member_claim', extractedFields: { v: 2 } }, '2026-09-24T01:00Z'),
      step('api-claim-recognition', null, '2026-09-24T04:00Z', 'FAILED'), // a later failure doesn't hide the last result
      step('api-member-verification', { memberVerifyResult: { m: 1 }, iasMemberInfoResponse: { i: 1 } }, '2026-09-24T02:00Z'),
      step('api-document-checking', { documentCheckResult: { issues: [] } }, '2026-09-24T02:00Z'),
      step('api-claim-preparation', { payload: { claimNo: 'C1' }, claimPrepMeta: { lines: [] }, isStp: false }, '2026-09-24T02:00Z'),
      step('api-claim-revision', { response: { success: true } }, '2026-09-24T02:00Z'),
    ]);
    expect(view).toEqual({
      recognizedType: 'ayas_member_claim',
      extractedFields: { v: 2 },
      memberVerifyResult: { m: 1 },
      iasMemberInfoResponse: { i: 1 },
      documentCheckResult: { issues: [] },
      iasClaimPayload: { claimNo: 'C1' },
      claimPrepMeta: { lines: [] },
      isStp: false,
      iasClaimResult: { success: true },
    });
  });

  it('hides the last claim preparation and revision once the case is sent back before claim preparation', () => {
    const prepared = [
      step('api-claim-recognition', { extractedFields: { v: 1 } }, '2026-09-24T01:00Z'),
      step('api-member-verification', { memberVerifyResult: { m: 1 } }, '2026-09-24T01:10Z'),
      step('api-document-checking', { documentCheckResult: { issues: ['x'] } }, '2026-09-24T01:20Z'),
      step('api-claim-preparation', { payload: { isSuspense: 'Y' }, claimPrepMeta: { lines: [] }, isStp: false }, '2026-09-24T01:30Z'),
      step('api-claim-revision', { response: { success: true } }, '2026-09-24T01:40Z'),
    ];
    const prepKeys = ['iasClaimPayload', 'claimPrepMeta', 'isStp', 'iasClaimResult'];
    expect(Object.keys(apiCaseView(prepared))).toEqual(expect.arrayContaining(prepKeys));

    // The reviewer lines' copy on the check result (claim preparation stop) is not a new check: still shown.
    const copy = step('api-document-checking', { documentCheckResult: { issues: ['x'] } }, '2026-09-24T02:00Z', 'DONE', { reviewerChecklist: true });
    expect(Object.keys(apiCaseView([...prepared, copy]))).toEqual(expect.arrayContaining(prepKeys));

    // New documents read again (or a correction checked again): back before claim preparation, the old pass is hidden.
    const back = apiCaseView([...prepared, step('api-document-checking', { documentCheckResult: { issues: [] } }, '2026-09-24T03:00Z')]);
    for (const key of prepKeys) expect(back).not.toHaveProperty(key);
    expect(back.documentCheckResult).toEqual({ issues: [] });

    // Claim preparation runs again: shown again.
    const again = apiCaseView([...prepared, step('api-document-checking', { documentCheckResult: { issues: [] } }, '2026-09-24T03:00Z'),
      step('api-claim-preparation', { payload: { isSuspense: 'N' }, claimPrepMeta: { lines: [] }, isStp: true }, '2026-09-24T03:10Z')]);
    expect(again).toMatchObject({ iasClaimPayload: { isSuspense: 'N' }, isStp: true });
    expect(again).not.toHaveProperty('iasClaimResult'); // the old revision stays hidden until the next one
  });

  it('adds nothing for jobs that have not produced output yet', () => {
    expect(apiCaseView([step('api-claim-intake', { clNo: '1' }, '2026-09-24T01:00Z')])).toEqual({});
  });
});

describe('getCase', () => {
  const call = async () => {
    const res = { status: jest.fn(() => res), json: jest.fn() };
    await getCase({ params: { id: 'case-1' } }, res);
    return res.json.mock.calls[0][0];
  };

  beforeEach(() => jest.clearAllMocks());

  it('returns an email case as before (plus its assessment summary and override info), no step lookup', async () => {
    const emailCase = { id: 'case-1', source: 'EMAIL', currentStatus: 'INCOMPLETE', extractedFields: { real: true }, toJSON: jest.fn() };
    Case.findByPk.mockResolvedValue(emailCase);

    const body = await call();

    expect(Object.keys(body)).toEqual(['case', 'close', 'events', 'documents', 'assessmentSummary', 'nextAction', 'override', 'retry', 'corrections', 'requests', 'claim']);
    expect(body.override).toMatchObject({ allowed: true, target: 'MEMBER_VERIFIED' });
    expect(body.nextAction).toMatchObject({ who: 'Customer', act: false }); // SYSTEM_4 E4-21: "Next" on the case page
    expect(body.case).toBe(emailCase); // the model instance itself, untouched
    expect(ApiCaseStep.findAll).not.toHaveBeenCalled();
  });

  it('fills an API case from its steps and includes the steps', async () => {
    Case.findByPk.mockResolvedValue({ id: 'case-1', source: 'API', toJSON: () => ({ id: 'case-1', source: 'API', extractedFields: null }) });
    const steps = [step('api-claim-recognition', { recognizedType: 'ayas_member_claim', extractedFields: { v: 1 } }, '2026-09-24T01:00Z')];
    ApiCaseStep.findAll.mockResolvedValue(steps);

    const body = await call();

    expect(body.case).toMatchObject({ id: 'case-1', source: 'API', recognizedType: 'ayas_member_claim', extractedFields: { v: 1 } });
    expect(body.apiSteps).toBe(steps);
    expect(body.assessmentSummary).toMatchObject({ lines: [], reviewPoints: [], needsReview: false });
    expect(body.assessmentSummary.journey).toEqual([{ stage: 'Recognised', result: 'Read by AI', why: 'Read as ayas_member_claim.' }]);
  });

  it("builds the API case's assessment summary from its step outputs", async () => {
    Case.findByPk.mockResolvedValue({ id: 'case-1', source: 'API', toJSON: () => ({ id: 'case-1', source: 'API' }) });
    ApiCaseStep.findAll.mockResolvedValue([
      step('api-member-verification', { memberVerifyResult: { outcome: 'MEMBER_REVIEW_REQUIRED', reasonCode: 'BANK_DETAILS_MISMATCH', reason: 'x' } }, '2026-09-24T01:00Z'),
    ]);

    const body = await call();

    expect(body.assessmentSummary.lines[0]).toMatchObject({ decision: 'Member check', result: 'BANK_DETAILS_MISMATCH' });
    expect(body.assessmentSummary.needsReview).toBe(true);
  });
});

// UAT 17/11 (owner 2026-11-19): the claim choices saved after the document check's preview show over it.
describe('apiCaseView preparationChoice', () => {
  const { apiCaseView } = require('../modules/api-pipeline/caseView');
  const key = { subtotal: 218915, date: '2026-06-10', voucherType: 'other' };
  const choice = { by: 'ulink', comment: 'ok', diagnosis: null, benefits: [], rejections: [{ voucher: 1, key, amount: null, remark: null }] };
  const read = (subtotal) => step('api-claim-recognition', { extractedFields: { invoices: { items: [{ subtotal: 36750 }, { subtotal, date: '2026-06-10', voucher_type: 'other' }] } } }, '2026-11-19T09:00Z');
  const doc = step('api-document-checking', { preparationPreview: { claimPrepMeta: {} } }, '2026-11-19T10:00Z');
  it('is the latest saved choice when it is newer than the preview, and none when older', () => {
    expect(apiCaseView([read(218915), doc, step('preparation-review', choice, '2026-11-19T10:05Z')]).preparationChoice).toEqual(choice);
    expect(apiCaseView([read(218915), step('preparation-review', choice, '2026-11-19T09:55Z'), doc]).preparationChoice).toBeUndefined();
  });
  it('drops a choice whose voucher changed since (the save and claim preparation would not use it)', () => {
    expect(apiCaseView([read(0), doc, step('preparation-review', choice, '2026-11-19T10:05Z')]).preparationChoice.rejections).toEqual([]);
  });
});

it('a held request leaves out a reviewer line marked done since, as its release does', async () => {
  Case.findByPk.mockResolvedValue({ id: 'c1', source: 'API', currentStatus: 'API_REQUEST_REVIEW', toJSON: () => ({ id: 'c1', source: 'API', currentStatus: 'API_REQUEST_REVIEW' }) });
  ApiCaseStep.findAll.mockResolvedValue([step('api-reply-intake', { heldEmail: { payload: { issues: ['No Medical Report(s)', 'Eye test date?'] } }, releaseTo: 'API_CLAIM_SUSPENDED' }, '2026-12-29T01:00Z')]);
  require('../db/models').CaseRequest.findAll.mockResolvedValue([{ id: 'r1', text: 'Eye test date?', doneAt: new Date() }]);
  const res = { json: jest.fn(), status: jest.fn().mockReturnThis() };
  await getCase({ params: { id: 'c1' } }, res);
  expect(res.json.mock.calls[0][0].case.heldRequest.issues).toEqual(['No Medical Report(s)']);
});
