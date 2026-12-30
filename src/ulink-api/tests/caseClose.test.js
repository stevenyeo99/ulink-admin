// Close case (modules/case-close/close.js): only a stuck case, with its history entry, and back again by Reopen. The
// model's guard (a closed case is moved by no job) is checked on the update hook itself.
jest.mock('../db/models', () => ({
  sequelize: { transaction: jest.fn((fn) => fn({ LOCK: { SHARE: 'SHARE' } })) },
  Case: { update: jest.fn(async () => [1]) },
  CaseEvent: { create: jest.fn(async () => ({})), findOne: jest.fn() },
  JobLock: { findAll: jest.fn(async () => []) },
}));
jest.mock('../modules/settings/settings', () => ({ getSettings: jest.fn(async () => ({ pipelineStaleMinutesApi: 90, pipelineStaleMinutesEmail: 30 })) }));

jest.mock('../modules/pipeline/service', () => ({ lockNames: () => ['api-claim-recognition', 'api-claim-revision', 'api-email-sender'] }));
jest.mock('../modules/review-lane/lane', () => ({ LANES: { API: { lock: 'api-review-pipeline' }, EMAIL: { lock: 'review-pipeline' } } }));
jest.mock('../modules/email-intake/service', () => ({ AWAITING_CUSTOMER_STATUSES: ['INCOMPLETE'] }));

const { Sequelize, DataTypes, Op } = require('sequelize');
const { Case, CaseEvent, JobLock } = require('../db/models');
const { closeState, closeCase, reopenCase } = require('../modules/case-close/close');
const { CASE_STATUSES, outcomeOf } = require('../modules/case-status/catalog');

const settings = { pipelineStaleMinutesApi: 90, pipelineStaleMinutesEmail: 30 };
const at = (currentStatus, minutesAgo = 0, extra = {}) => ({ id: 'c1', source: currentStatus.startsWith('API_') ? 'API' : 'EMAIL', currentStatus, updatedAt: new Date(Date.now() - minutesAgo * 60000), ...extra });
const who = { operator: 'Aye (aye)', comment: 'Assessed by hand in IAS' };

beforeEach(() => jest.clearAllMocks());

it('a case can be closed when it waits for somebody, failed, or its claim waits in IAS; never when it is finished', () => {
  for (const [code, { group }] of Object.entries(CASE_STATUSES)) {
    const expected = ['needs_review', 'waiting_customer', 'failed'].includes(group) || ['CLAIM_CREATED', 'API_CLAIM_REVISED'].includes(code);
    expect([code, closeState(at(code), settings).allowed]).toEqual([code, expected]);
  }
  expect(closeState(at('API_CLAIM_APPROVED', 99999), settings).allowed).toBe(false);
  // Closing a claim that waits in IAS stops its report: the page says so, and only there.
  expect(closeState(at('CLAIM_CREATED', 0, { isStp: true }), settings).warning).toMatch('settlement report');
  expect(closeState(at('INCOMPLETE'), settings).warning).toBeUndefined();
});

it('a case the pipeline is moving can be closed only once it is stuck, by the limit of its flow', () => {
  expect(closeState(at('API_MATERIALS_DOWNLOADED', 60), settings)).toMatchObject({ allowed: false, reason: expect.stringContaining('still working') });
  expect(closeState(at('API_MATERIALS_DOWNLOADED', 91), settings).allowed).toBe(true);
  expect(closeState(at('RECOGNIZED', 31), settings).allowed).toBe(true);
  // A healthy wait for IAS or the console, however long.
  expect(closeState(at('API_AWAITING_CSR', 99999), settings).allowed).toBe(false);
  // The review lane still checks it after a decision.
  expect(closeState(at('API_DOCUMENTS_REVIEW', 5, { reviewPendingAt: new Date() }), settings).allowed).toBe(false);
});

it('closes with who and why in the history, only if the case is still where it was', async () => {
  await expect(closeCase(at('API_DOCUMENTS_UNSURE'), who)).resolves.toEqual({ previousStatus: 'API_DOCUMENTS_UNSURE', currentStatus: 'API_CLOSED' });
  expect(Case.update.mock.calls[0][1]).toMatchObject({ where: { id: 'c1', currentStatus: 'API_DOCUMENTS_UNSURE' } });
  expect(CaseEvent.create.mock.calls[0][0]).toMatchObject({ prevStatus: 'API_DOCUMENTS_UNSURE', newStatus: 'API_CLOSED', reasonCode: 'CASE_CLOSED', message: 'Closed by Aye (aye) — Assessed by hand in IAS' });

  Case.update.mockResolvedValueOnce([0]);
  CaseEvent.create.mockClear();
  await expect(closeCase(at('INCOMPLETE'), who)).resolves.toMatchObject({ status: 409 });
  expect(CaseEvent.create).not.toHaveBeenCalled();
});

it('no case is closed while a job of its flow runs; a lock left by a stopped run does not block it', async () => {
  JobLock.findAll.mockResolvedValueOnce([{ running: true, startedAt: new Date() }]);
  await expect(closeCase(at('API_CLAIM_PAYLOAD_PREPARED', 200), who)).resolves.toMatchObject({ status: 409, error: expect.stringContaining('running a job') });
  expect(Case.update).not.toHaveBeenCalled();
  expect(JobLock.findAll.mock.calls[0][0]).toMatchObject({ lock: 'SHARE', where: { blockName: ['api-claim-recognition', 'api-claim-revision', 'api-email-sender', 'api-review-pipeline'] } });

  JobLock.findAll.mockResolvedValueOnce([{ running: true, startedAt: new Date(Date.now() - 31 * 60000) }]);
  await expect(closeCase(at('API_CLAIM_SUSPENDED'), who)).resolves.toMatchObject({ currentStatus: 'API_CLOSED' });
});

it('Reopen puts the case back where it was closed', async () => {
  CaseEvent.findOne.mockResolvedValue({ prevStatus: 'API_MANUAL_REVIEW' });
  await expect(reopenCase(at('API_CLOSED'), who)).resolves.toMatchObject({ currentStatus: 'API_MANUAL_REVIEW' });
  expect(Case.update.mock.calls[0][1]).toMatchObject({ reopen: true });
  await expect(reopenCase(at('API_MANUAL_REVIEW'), who)).resolves.toMatchObject({ status: 400 });
});

it('Reopen reads an email case again when the customer sent documents while it was closed', async () => {
  CaseEvent.findOne.mockResolvedValueOnce({ prevStatus: 'INCOMPLETE', createdAt: new Date() }).mockResolvedValueOnce({ id: 'reply' });
  await expect(reopenCase(at('CLOSED'), who)).resolves.toMatchObject({ currentStatus: 'READY_FOR_DOCUMENT_READING' });
  CaseEvent.findOne.mockResolvedValueOnce({ prevStatus: 'INCOMPLETE', createdAt: new Date() }).mockResolvedValueOnce(null);
  await expect(reopenCase(at('CLOSED'), who)).resolves.toMatchObject({ currentStatus: 'INCOMPLETE' });
});

it('no job moves a closed case: the model adds the guard to every status update, except Reopen', async () => {
  const model = require('../db/models/case')(new Sequelize({ dialect: 'postgres', logging: false }), DataTypes);
  const guarded = async (attributes, options = {}) => {
    const o = { attributes, where: { id: 'c1' }, ...options };
    await model.runHooks('beforeBulkUpdate', o);
    return o.where;
  };
  expect(await guarded({ currentStatus: 'RECOGNIZED' })).toEqual({ [Op.and]: [{ id: 'c1' }, { currentStatus: { [Op.notIn]: ['CLOSED', 'API_CLOSED'] } }] });
  expect(await guarded({ currentStatus: 'RECOGNIZED' }, { reopen: true })).toEqual({ id: 'c1' });
  expect(await guarded({ payAmt: 1 })).toEqual({ id: 'c1' });
});

it('the Overview chart counts it apart, not as a success of the system', () => {
  expect([outcomeOf('API_CLOSED'), outcomeOf('CLOSED')]).toEqual(['closed', 'closed']);
});
