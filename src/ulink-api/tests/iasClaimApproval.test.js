// ias-claim-approval (email) and api-claim-approval (API): a non-STP claim moves on once JD3 approved it in IAS,
// with what IAS paid and rejected. IAS and the database are mocked.

jest.mock('../db/models', () => ({
  sequelize: { transaction: (fn) => fn('tx') },
  Case: { findAll: jest.fn(), update: jest.fn() },
  CaseEvent: { create: jest.fn() },
}));
jest.mock('../modules/ias-claim-stp/iasClaimStatusClient', () => ({ getClaimStatus: jest.fn(), downloadFile: jest.fn() }));

const { Case, CaseEvent } = require('../db/models');
const { getClaimStatus } = require('../modules/ias-claim-stp/iasClaimStatusClient');
const approval = require('../modules/ias-claim-approval/service');
const { job: apiJob } = require('../modules/api-claim-approval/service');

const settled = { SCMA_OID_CL_STATUS: 'CL_STATUS_FC', FILENAME: 'CSR_CC_02_1.pdf', PATH: '/AYAS/Claims/', PAY_AMT: '1500.00', REJ_AMT: 380 };
const pending = { SCMA_OID_CL_STATUS: 'CL_STATUS_PV', FILENAME: '', PATH: '' };
const answer = (...results) => ({ success: true, payload: { results } });
const emailCase = { id: 'case-1', claimNo: 'CL-1', currentStatus: 'CLAIM_CREATED', createdAt: new Date('2026-12-01T05:00:00Z') };

beforeEach(() => {
  jest.clearAllMocks();
  Case.update.mockResolvedValue([1]);
});

it('asks IAS from the day the case was created, not today', async () => {
  getClaimStatus.mockResolvedValue(answer(pending));
  await approval.checkApproval({ claimNo: 'CL-1', since: emailCase.createdAt });
  expect(getClaimStatus).toHaveBeenCalledWith({ claimNo: 'CL-1', fromDatetime: '12012026_00:00' });
});

it('email: saves the amounts and moves the case to CLAIM_APPROVED once IAS has the settlement row', async () => {
  Case.findAll.mockResolvedValue([emailCase]);
  getClaimStatus.mockResolvedValue(answer(pending, settled));

  expect(await approval.run()).toEqual({ processed: 1, waiting: 0, errors: [] });
  expect(Case.update).toHaveBeenCalledWith(
    { currentStatus: 'CLAIM_APPROVED', payAmt: 1500, rejAmt: 380 },
    { where: { id: 'case-1', currentStatus: 'CLAIM_CREATED' }, transaction: 'tx' }
  );
  expect(CaseEvent.create.mock.calls[0][0]).toMatchObject({ newStatus: 'CLAIM_APPROVED', message: expect.stringContaining('paid 1500, rejected 380') });
});

it('email: picks only non-STP claims at CLAIM_CREATED', async () => {
  Case.findAll.mockResolvedValue([]);
  await approval.run();
  const { where } = Case.findAll.mock.calls[0][0];
  expect(where.currentStatus).toBe('CLAIM_CREATED');
  expect(where.isStp).toEqual({ [require('sequelize').Op.not]: true });
});

it('email: leaves the case waiting while JD3 has not approved it, and for the next run on an IAS error', async () => {
  Case.findAll.mockResolvedValue([emailCase, { ...emailCase, id: 'case-2' }]);
  getClaimStatus.mockResolvedValueOnce(answer(pending)).mockRejectedValueOnce(new Error('IAS timeout'));

  expect(await approval.run()).toEqual({ processed: 0, waiting: 1, errors: [{ caseId: 'case-2', error: 'IAS timeout' }] });
  expect(Case.update).not.toHaveBeenCalled();
});

it('API: waits at API_CLAIM_REVISED, then saves the amounts with the move to API_CLAIM_APPROVED', async () => {
  const input = { 'api-claim-intake': { clNo: 'CL-9' } };
  const caseRecord = { id: 'case-9', createdAt: emailCase.createdAt };
  expect(apiJob.inputStatus).toBe('API_CLAIM_REVISED');

  getClaimStatus.mockResolvedValue(answer(pending));
  expect(await apiJob.process({ caseRecord, input })).toMatchObject({ wait: true });

  getClaimStatus.mockResolvedValue(answer({ ...settled, REJ_AMT: '0' }));
  const result = await apiJob.process({ caseRecord, input });
  expect(result).toMatchObject({ nextStatus: 'API_CLAIM_APPROVED', output: { payAmt: 1500, rejAmt: 0 } });
  await result.save('tx');
  expect(Case.update).toHaveBeenCalledWith({ payAmt: 1500, rejAmt: 0 }, { where: { id: 'case-9' }, transaction: 'tx' });
});
