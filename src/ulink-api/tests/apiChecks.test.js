// api-member-verification / api-document-checking: both hand the OCR output to the email flow's
// own (unchanged) checkCase and map its outcome to API statuses. The email checks are mocked —
// what matters is the input they get and how their answers are mapped.

// A reviewer's own lines (SYSTEM_4 E4-28): none open — no database here.
jest.mock('../modules/case-requests/requests', () => ({ ...jest.requireActual('../modules/case-requests/requests'), openRequests: jest.fn(async () => []) }));
jest.mock('../modules/member-verification/service', () => ({ checkCase: jest.fn() }));
// The last member check's step (its head picks are reused, SYSTEM_5 member balance) — no database here.
jest.mock('../db/models', () => ({ ...jest.requireActual('../db/models'), ApiCaseStep: { findOne: jest.fn(async () => null) } }));
jest.mock('../modules/document-checking/service', () => ({ ...jest.requireActual('../modules/document-checking/service'), checkCase: jest.fn() }));

const memberEmail = require('../modules/member-verification/service');
const { ApiCaseStep } = require('../db/models');
const documentEmail = require('../modules/document-checking/service');
const { job: memberJob } = require('../modules/api-member-verification/service');
const { job: documentJob } = require('../modules/api-document-checking/service');

const extractedFields = { claimant: { claimant_nrc_passport: '12/ABC(N)123456' } };
const input = { 'api-claim-recognition': { recognizedType: 'ayas_member_claim', extractedFields, pageCount: 7 } };
const recognized = { id: 'case-1', currentStatus: 'API_RECOGNIZED' };

beforeEach(() => jest.clearAllMocks());

describe('api-member-verification', () => {
  it('takes the OCR output and re-checks cases waiting on a member issue', () => {
    expect(memberJob).toMatchObject({ inputStatus: ['API_RECOGNIZED', 'API_MEMBER_REVIEW_REQUIRED', 'API_BENEFIT_REVIEW'], inputs: ['api-claim-recognition'] });
  });

  it("passes the extracted fields to the email flow's member check and moves on when verified", async () => {
    memberEmail.checkCase.mockResolvedValue({ outcome: 'MEMBER_VERIFIED', result: { reasonCode: null }, iasResponse: { success: true } });

    const result = await memberJob.process({ caseRecord: recognized, input });

    expect(memberEmail.checkCase).toHaveBeenCalledWith(expect.objectContaining({ id: 'case-1', source: 'API', extractedFields, recognizedType: 'ayas_member_claim' }));
    expect(result).toMatchObject({
      nextStatus: 'API_READY_FOR_DOCUMENT_CHECKING',
      output: { outcome: 'MEMBER_VERIFIED', memberVerifyResult: { reasonCode: null }, iasMemberInfoResponse: { success: true }, email: null },
    });
  });

  it("hands the last member check's result on, so its head picks are reused", async () => {
    ApiCaseStep.findOne.mockResolvedValueOnce({ output: { memberVerifyResult: { balance: { picks: [{ voucher: 0 }] } } } });
    memberEmail.checkCase.mockResolvedValue({ outcome: 'MEMBER_VERIFIED', result: {}, iasResponse: { success: true } });
    await memberJob.process({ caseRecord: recognized, input });
    expect(memberEmail.checkCase).toHaveBeenCalledWith(expect.objectContaining({ memberVerifyResult: { balance: { picks: [{ voucher: 0 }] } } }));
  });

  it('sends a member issue to review, with the internal email the email flow would send', async () => {
    memberEmail.checkCase.mockResolvedValue({ outcome: 'MEMBER_REVIEW_REQUIRED', result: { reasonCode: 'MEMBER_NOT_FOUND' }, iasResponse: {} });
    const result = await memberJob.process({ caseRecord: recognized, input });
    expect(result).toMatchObject({
      nextStatus: 'API_MEMBER_REVIEW_REQUIRED',
      output: { email: { taskType: 'MEMBER_VERIFY_ISSUE', audience: 'internal', payload: { caseId: 'case-1', reasonCode: 'MEMBER_NOT_FOUND' }, dedupeKey: 'MEMBER_NOT_FOUND' } },
    });
  });

  it('keeps waiting when a re-check still fails, and moves on once IAS is fixed', async () => {
    const waiting = { id: 'case-1', currentStatus: 'API_MEMBER_REVIEW_REQUIRED' };

    memberEmail.checkCase.mockResolvedValue({ outcome: 'MEMBER_REVIEW_REQUIRED', result: { reasonCode: 'MEMBER_NOT_FOUND' }, iasResponse: {} });
    expect(await memberJob.process({ caseRecord: waiting, input })).toMatchObject({ wait: true });

    memberEmail.checkCase.mockResolvedValue({ outcome: 'MEMBER_VERIFIED', result: {}, iasResponse: {} });
    expect(await memberJob.process({ caseRecord: waiting, input })).toMatchObject({ nextStatus: 'API_READY_FOR_DOCUMENT_CHECKING' });
  });
});

describe('api-document-checking', () => {
  const ready = { id: 'case-1', currentStatus: 'API_READY_FOR_DOCUMENT_CHECKING' };

  it('runs after the member check, on the OCR output', () => {
    expect(documentJob).toMatchObject({ inputStatus: 'API_READY_FOR_DOCUMENT_CHECKING', inputs: ['api-claim-recognition'] });
  });

  it("passes the extracted fields to the email flow's document check and verifies complete documents", async () => {
    documentEmail.checkCase.mockResolvedValue({ outcome: 'DOCUMENT_CHECKED', result: { passed: true, issues: [] } });

    const result = await documentJob.process({ caseRecord: ready, input });

    expect(documentEmail.checkCase).toHaveBeenCalledWith({ id: 'case-1', extractedFields, recognizedType: 'ayas_member_claim' });
    expect(result).toMatchObject({
      nextStatus: 'API_DOCUMENTS_VERIFIED',
      output: { outcome: 'DOCUMENT_CHECKED', email: null },
    });
  });

  it('holds missing documents for a person, with the customer email the email flow would send kept aside', async () => {
    documentEmail.checkCase.mockResolvedValue({
      outcome: 'INCOMPLETE',
      result: { passed: false, issues: ['No Medical Report(s)', 'Missing voucher(s)'], details: [{ issue: 'Missing voucher(s)', reason: 'No voucher page found' }] },
    });
    const result = await documentJob.process({ caseRecord: ready, input });
    expect(result).toMatchObject({
      nextStatus: 'API_DOCUMENTS_REVIEW',
      message: expect.stringContaining('No Medical Report(s)'),
      output: {
        documentCheckResult: { issues: ['No Medical Report(s)', 'Missing voucher(s)'] },
        // Same payload and dedupe key as the email flow's MISSING_DOCUMENTS task; sent when a person releases it.
        heldEmail: {
          taskType: 'MISSING_DOCUMENTS',
          audience: 'customer',
          // The approved wording only — the reason ('No voucher page found') is for the reviewer, not the customer.
          payload: { issues: ['No Medical Report(s)', 'Missing voucher(s)'] },
          dedupeKey: 'Missing voucher(s)|No Medical Report(s)',
        },
      },
    });
  });
});
