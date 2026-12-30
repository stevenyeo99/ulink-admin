// ias-claim-approval (email) and api-claim-approval (API): a non-STP claim moves on once JD3 approved it in IAS,
// with what IAS paid and rejected. IAS and the database are mocked.

jest.mock('../db/models', () => ({
  sequelize: { transaction: (fn) => fn('tx') },
  Case: { findAll: jest.fn(), update: jest.fn() },
  CaseEvent: { create: jest.fn() },
  ApiCaseStep: {},
}));
jest.mock('../modules/ias-claim-stp/iasClaimStatusClient', () => ({ getClaimStatus: jest.fn(), downloadFile: jest.fn() }));
// The CSR download (ias-claim-stp's downloadAndStore) and the email-flow task queue.
jest.mock('../modules/ias-claim-stp/service', () => ({
  ...jest.requireActual('../modules/ias-claim-stp/service'),
  downloadAndStore: jest.fn(async (c, r) => ({ csrFilePath: `/csr/${c.claimNo}/${r.filename}`, filename: r.filename })),
}));
jest.mock('../modules/shared/emailTaskQueue', () => ({ queueDedupedTask: jest.fn() }));

const { Op } = require('sequelize');
const config = require('../config');
const { Case, CaseEvent } = require('../db/models');
const { getClaimStatus } = require('../modules/ias-claim-stp/iasClaimStatusClient');
const approval = require('../modules/ias-claim-approval/service');
const { job: apiJob, run: runApi } = require('../modules/api-claim-approval/service');
const { downloadAndStore } = require('../modules/ias-claim-stp/service');
const { queueDedupedTask } = require('../modules/shared/emailTaskQueue');

const settled = { SCMA_OID_CL_STATUS: 'CL_STATUS_FC', FILENAME: 'CSR_CC_02_1.pdf', PATH: '/AYAS/Claims/', PAY_AMT: '1500.00', REJ_AMT: 380 };
const pending = { SCMA_OID_CL_STATUS: 'CL_STATUS_PV', FILENAME: '', PATH: '' };
const answer = (...results) => ({ success: true, payload: { results } });
const emailCase = { id: 'case-1', claimNo: 'CL-1', currentStatus: 'CLAIM_CREATED', createdAt: new Date('2026-12-01T05:00:00Z') };

beforeEach(() => {
  jest.clearAllMocks();
  Case.update.mockResolvedValue([1]);
  config.claimApproval.createdFrom = '2026-12-01T00:00:00+07:00';
});

// Owner, 2026-12-30: old waiting claims get no late CSR email.
describe('the start date', () => {
  it('email and API: only cases created from it on', async () => {
    Case.findAll.mockResolvedValue([]);
    await approval.run();
    await runApi();
    const [email, api] = Case.findAll.mock.calls.map(([query]) => query.where);
    const createdAt = { [Op.gte]: new Date('2026-11-30T17:00:00Z') };
    expect(email.createdAt).toEqual(createdAt);
    expect(api).toMatchObject({ source: 'API', currentStatus: 'API_CLAIM_REVISED' });
    expect(api.createdAt).toEqual(createdAt);
  });

  it.each([null, '', 'soon', '1', '05/01/2027', '2027-01-05T00:00:00', '2027-13-05T00:00:00+07:00'])('missing or not a date (%p): both jobs fail and touch nothing', async (value) => {
    config.claimApproval.createdFrom = value;
    await expect(approval.run()).rejects.toThrow('CLAIM_APPROVAL_CREATED_FROM');
    await expect((async () => runApi())()).rejects.toThrow('CLAIM_APPROVAL_CREATED_FROM');
    expect(Case.findAll).not.toHaveBeenCalled();
    expect(getClaimStatus).not.toHaveBeenCalled();
  });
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

// Owner, 2026-12-21: the CSR goes to the customer for every non-STP decision (a full rejection too), but only once the
// settlement row is 5 minutes old by its CRT_DATETIME (the server's local time, as IAS's), so a JD3 correction is read first.
describe('the CSR email after JD3', () => {
  const madeAt = { ...settled, CRT_DATETIME: '12212026_15:00' };
  const at = (hhmm) => new Date(2026, 11, 21, ...hhmm.split(':').map(Number)); // local time

  it('waits for 5 minutes after IAS made the settlement row', async () => {
    getClaimStatus.mockResolvedValue(answer(madeAt));
    expect(await approval.checkApproval({ claimNo: 'CL-1', since: emailCase.createdAt }, at('15:04'))).toEqual({ ready: false });
    expect(await approval.checkApproval({ claimNo: 'CL-1', since: emailCase.createdAt }, at('15:05')))
      .toMatchObject({ ready: true, filename: 'CSR_CC_02_1.pdf', filepath: '/AYAS/Claims/' });
  });

  it('email: downloads the CSR and queues the CSR_REPORT email, a full rejection too', async () => {
    Case.findAll.mockResolvedValue([emailCase]);
    getClaimStatus.mockResolvedValue(answer({ ...settled, PAY_AMT: '0' }));
    expect(await approval.run()).toEqual({ processed: 1, waiting: 0, errors: [] });
    expect(queueDedupedTask).toHaveBeenCalledWith('tx', {
      caseId: 'case-1', taskType: 'CSR_REPORT', dedupeKey: 'CSR_CC_02_1.pdf', payload: { csrFilePath: '/csr/CL-1/CSR_CC_02_1.pdf', claimNo: 'CL-1' },
    });
  });

  it('email: a failed download leaves the case for the next run', async () => {
    Case.findAll.mockResolvedValue([emailCase]);
    getClaimStatus.mockResolvedValue(answer(settled));
    downloadAndStore.mockRejectedValueOnce(new Error('download timeout'));
    expect(await approval.run()).toEqual({ processed: 0, waiting: 0, errors: [{ caseId: 'case-1', error: 'download timeout' }] });
    expect(Case.update).not.toHaveBeenCalled();
  });

  it('API: asks api-email-sender for the CSR_REPORT email', async () => {
    getClaimStatus.mockResolvedValue(answer(settled));
    const result = await apiJob.process({ caseRecord: { id: 'case-9', createdAt: emailCase.createdAt }, input: { 'api-claim-intake': { clNo: 'CL-9' } } });
    expect(result.output.email).toEqual({ taskType: 'CSR_REPORT', audience: 'customer', payload: { csrFilePath: '/csr/CL-9/CSR_CC_02_1.pdf', claimNo: 'CL-9' }, dedupeKey: 'CSR_CC_02_1.pdf' });
  });
});

it('waits 5 minutes from the latest decision, and starts again after a reset to pending', async () => {
  const at = (row, time) => ({ ...row, CRT_DATETIME: `12222026_${time}` });
  const now = (h, m) => new Date(2026, 11, 22, h, m);
  const check = (time) => approval.checkApproval({ claimNo: 'CL-1', since: emailCase.createdAt }, time);
  const first = [at(settled, '15:41'), at(pending, '15:50')];
  getClaimStatus.mockResolvedValue(answer(...first));
  expect(await check(now(16, 30))).toEqual({ ready: false }); // pending again: the old approval never counts

  getClaimStatus.mockResolvedValue(answer(...first, at({ ...settled, FILENAME: 'CSR_CC_03_1.pdf', PAY_AMT: 1880, REJ_AMT: 0 }, '16:31')));
  expect(await check(now(16, 35))).toEqual({ ready: false });
  expect(await check(now(16, 36))).toMatchObject({ ready: true, filename: 'CSR_CC_03_1.pdf', payAmt: 1880, rejAmt: 0 });
});
