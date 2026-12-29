// api-claim-revision: sends the prepared body to IAS and maps the answer like the email flow's
// claim creation. The IAS client is mocked; no real IAS write.

jest.mock('../modules/api-claim-revision/iasClient', () => ({ reviseClaim: jest.fn() }));
jest.mock('../db/models', () => ({ Case: { update: jest.fn() }, ApiCaseStep: { create: jest.fn() }, CaseEvent: { findAll: jest.fn(async () => []), findOne: jest.fn(async () => null) } }));

const { reviseClaim } = require('../modules/api-claim-revision/iasClient');
const { job } = require('../modules/api-claim-revision/service');

const caseRecord = { id: 'case-1', currentStatus: 'API_CLAIM_PAYLOAD_PREPARED' };
const inputWith = ({ isSuspense, isStp, documentsComplete = isSuspense === 'N' }) => ({
  'api-claim-preparation': { payload: { claimNo: '2604050015', isSuspense, Items: [] }, documentsComplete, isStp },
});

beforeEach(() => jest.clearAllMocks());

it('receives the prepared payload and runs on API_CLAIM_PAYLOAD_PREPARED', () => {
  expect(job).toMatchObject({
    inputStatus: 'API_CLAIM_PAYLOAD_PREPARED',
    inputs: ['api-claim-preparation'],
    optionalInputs: ['api-claim-recognition', 'api-member-verification', 'api-document-checking', 'case-override'],
  });
});

it('sends the prepared body as-is and marks a complete claim revised, handing non-STP to JD3', async () => {
  reviseClaim.mockResolvedValue({ success: true, payload: { claimNo: '2604050015' } });
  const input = inputWith({ isSuspense: 'N', isStp: false });

  const result = await job.process({ caseRecord, input });

  expect(reviseClaim).toHaveBeenCalledWith(input['api-claim-preparation'].payload);
  expect(result).toMatchObject({
    nextStatus: 'API_CLAIM_REVISED',
    output: { isSuspense: 'N', email: { taskType: 'CLAIM_APPROVAL_REVIEW', audience: 'internal', payload: { caseId: 'case-1', claimNo: '2604050015', revised: true } } },
  });
});

it('hands a non-STP claim with complete documents to JD3, although it is suspended in IAS (owner 2026-12-23)', async () => {
  reviseClaim.mockResolvedValue({ success: true });
  const result = await job.process({ caseRecord, input: inputWith({ isSuspense: 'Y', isStp: false, documentsComplete: true }) });
  expect(result).toMatchObject({ nextStatus: 'API_CLAIM_REVISED', output: { isSuspense: 'Y', email: { taskType: 'CLAIM_APPROVAL_REVIEW' } } });
});

it("puts the AI assessment from the earlier jobs' results into the JD3 email", async () => {
  reviseClaim.mockResolvedValue({ success: true });
  const input = {
    ...inputWith({ isSuspense: 'N', isStp: false }),
    'api-member-verification': { memberVerifyResult: { outcome: 'MEMBER_VERIFIED', checks: { hard: { dobMatch: true } } } },
    'api-document-checking': { documentCheckResult: { checklist: [{ code: 'NO_MEDICAL_REPORT', label: 'x', passed: true, confidence: 0.3, note: 'Maybe page 2.' }] } },
  };

  const { assessment } = (await job.process({ caseRecord, input })).output.email.payload;

  expect(assessment).toContain('Member check: Verified');
  expect(assessment).toContain('Medical record present: OK');
  expect(assessment).toContain('Next review points:');
});

it('sends an STP claim on to the settlement report (no approval email), keeping its AI assessment', async () => {
  reviseClaim.mockResolvedValue({ success: true });
  const result = await job.process({ caseRecord, input: inputWith({ isSuspense: 'N', isStp: true }) });
  expect(result).toMatchObject({ nextStatus: 'API_AWAITING_CSR', output: { email: null } });
  expect(result.output.assessment).toEqual(expect.any(String));

  const nonStp = await job.process({ caseRecord, input: inputWith({ isSuspense: 'N', isStp: false }) });
  expect(nonStp.output.assessment).toBeNull();
});

it('marks a revision with missing documents suspended, and tells the team what is missing and why', async () => {
  reviseClaim.mockResolvedValue({ success: true });
  const input = {
    ...inputWith({ isSuspense: 'Y', isStp: false }),
    'api-document-checking': { documentCheckResult: { passed: false, issues: ['Medical record missing', 'Bank name unclear'], checklist: [], details: [] } },
  };
  const result = await job.process({ caseRecord, input });
  expect(result).toMatchObject({
    nextStatus: 'API_CLAIM_SUSPENDED',
    output: {
      isSuspense: 'Y',
      email: {
        taskType: 'DOCUMENTS_INCOMPLETE',
        audience: 'internal',
        payload: { caseId: 'case-1', claimNo: '2604050015', issues: ['Medical record missing', 'Bank name unclear'] },
        dedupeKey: 'Bank name unclear|Medical record missing',
      },
    },
  });
  expect(result.output.email.payload.assessment).toMatch(/^Why the case went this way:\n/);
  expect(result.output.email.payload.assessment).toContain('Now — Documents incomplete');
});

it("treats IAS's success:false as a rejection: not retried, internal email", async () => {
  reviseClaim.mockResolvedValue({ success: false, error: 'Claim not found' });
  const result = await job.process({ caseRecord, input: inputWith({ isSuspense: 'N', isStp: false }) });
  expect(result).toMatchObject({
    nextStatus: 'API_CLAIM_REVISION_FAILED',
    output: { email: { taskType: 'CLAIM_SUBMIT_ISSUE', audience: 'internal', payload: { caseId: 'case-1', errorMessage: 'Claim not found' } } },
  });
});

it('lets a technical failure throw, so the runner retries it next run', async () => {
  reviseClaim.mockRejectedValue(new Error('IAS claim revision request timed out after 30000ms'));
  await expect(job.process({ caseRecord, input: inputWith({ isSuspense: 'N', isStp: false }) })).rejects.toThrow(/timed out/);
});

it("a reviewer's open lines (SYSTEM_4 E4-28): the suspended team email names them, keyed like the request's own email", async () => {
  reviseClaim.mockResolvedValue({ success: true });
  const documentCheckResult = { passed: false, issues: ['No Medical Report(s)'], checklist: [{ code: 'PERSON_REQUEST', passed: false, requests: [{ text: 'Treatment date on the eye test record' }] }] };
  const result = await job.process({ caseRecord, input: { ...inputWith({ isSuspense: 'Y', isStp: false }), 'api-document-checking': { documentCheckResult } } });
  expect(result.save).toBeUndefined(); // already asked with the request itself
  expect(result.output.email).toMatchObject({
    taskType: 'DOCUMENTS_INCOMPLETE',
    payload: { issues: ['No Medical Report(s)'], requested: ['Treatment date on the eye test record'] },
    dedupeKey: 'requested|Treatment date on the eye test record|No Medical Report(s)',
  });
  // Added at claim preparation (unasked): the customer's request is saved with it, dated before the revision step, so it
  // is sent first and opens the ticket. The documents a person overrode are not asked for.
  const { ApiCaseStep, CaseEvent } = require('../db/models');
  const added = { ...inputWith({ isSuspense: 'Y', isStp: false }), 'api-document-checking': { documentCheckResult, unasked: ['Treatment date on the eye test record'] } };
  await (await job.process({ caseRecord, input: added })).save('tx');
  expect(ApiCaseStep.create.mock.calls[0][0].output.email.payload.issues).toEqual(['No Medical Report(s)', 'Treatment date on the eye test record']);
  ApiCaseStep.create.mockClear();
  CaseEvent.findAll.mockResolvedValueOnce([{ reasonCode: 'MANUAL_OVERRIDE', prevStatus: 'API_DOCUMENTS_REVIEW', createdAt: 'T', message: 'x' }]);
  await (await job.process({ caseRecord, input: added })).save('tx');
  expect(ApiCaseStep.create).toHaveBeenCalledWith(expect.objectContaining({
    job: 'case-review', createdAt: expect.any(Date),
    output: { email: expect.objectContaining({ taskType: 'MISSING_DOCUMENTS', audience: 'customer', payload: { issues: ['Treatment date on the eye test record'] } }) },
  }), { transaction: 'tx' });
});

it('saves the paid and rejected amounts with the status move for an STP claim only', async () => {
  const { Case } = require('../db/models');
  reviseClaim.mockResolvedValue({ success: true, payload: { totalApprovedAmt: '900.00', totalRejectedAmt: 0 } });

  const stp = await job.process({ caseRecord, input: inputWith({ isSuspense: 'N', isStp: true }) });
  await stp.save('tx');
  expect(Case.update).toHaveBeenCalledWith({ payAmt: 900, rejAmt: 0 }, { where: { id: 'case-1' }, transaction: 'tx' });

  const nonStp = await job.process({ caseRecord, input: inputWith({ isSuspense: 'N', isStp: false }) });
  expect(nonStp.save).toBeUndefined();
  const suspended = await job.process({ caseRecord, input: inputWith({ isSuspense: 'Y', isStp: true }) });
  expect(suspended.save).toBeUndefined();
});
