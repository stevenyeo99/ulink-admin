// SYSTEM_4 E4-28: a reviewer's own checklist lines on one case — what the predefined checklist misses. The AI cannot
// check them, so open lines hold a passed check for a person; they go to the customer with the missing documents (owner, 2026-12-29). The
// database is replaced here.

jest.mock('../db/models', () => ({
  sequelize: { transaction: (fn) => fn('tx') },
  Case: { findByPk: jest.fn(), update: jest.fn(async () => [1]) },
  CaseEvent: { create: jest.fn(), findAll: jest.fn(async () => []), findOne: jest.fn(async () => null) },
  CaseRequest: { findAll: jest.fn(async () => []), update: jest.fn(async () => [1]), bulkCreate: jest.fn() },
  ApiCaseStep: { findAll: jest.fn(async () => []), findOne: jest.fn(), create: jest.fn() },
  CaseClaim: { destroy: jest.fn() },
  EmailThread: { findAll: jest.fn(async () => [{ id: 't1' }]) },
  EmailMessage: { findOne: jest.fn(async () => null) }, // no customer reply
  Setting: { findAll: jest.fn(async () => []) },
}));
jest.mock('../jobs/jobLock', () => ({ acquire: jest.fn(async () => false), release: jest.fn() }));
jest.mock('../modules/shared/emailTaskQueue', () => ({ queueDedupedTask: jest.fn() }));
jest.mock('../modules/document-checking/service', () => ({ ...jest.requireActual('../modules/document-checking/service'), checkCase: jest.fn() }));

const { Case, CaseRequest, ApiCaseStep, CaseEvent, Setting } = require('../db/models');
const { queueDedupedTask } = require('../modules/shared/emailTaskQueue');
const documentChecking = require('../modules/document-checking/service');
const { job: apiDocumentJob, emailFor } = require('../modules/api-document-checking/service');
const { validateLines, withRequests, withoutClosedLines } = require('../modules/case-requests/requests');
const { buildAssessmentSummary } = require('../modules/assessment-summary/summary');
const { render } = require('../modules/email-sender/templates');
const { requestInformation, markRequestDone, getEmailDraft } = require('../controllers/cases/requestsController');
const { queueEntry } = require('../modules/review-queue/queue');

const LINE = 'Need to fill treatment date in the eye test record';
const open = [{ id: 'r1', text: LINE, createdBy: 'Ulink (ulink)', createdAt: '2026-10-16T02:00:00Z' }];
const passed = { passed: true, issues: [], details: [], checklist: [] };
const failed = { passed: false, issues: ['No Medical Report(s)'], details: [], checklist: [] };
beforeEach(() => { jest.clearAllMocks(); CaseRequest.findAll.mockResolvedValue([]); });

it('lines: at least one, at most 10, each at most 300 characters, repeats once', () => {
  expect(validateLines([' a ', 'a', ''])).toEqual({ lines: ['a'] });
  expect(validateLines([]).error).toBeDefined();
  expect(validateLines(Array(11).fill(0).map((_, i) => `l${i}`)).error).toBeDefined();
  expect(validateLines(['x'.repeat(301)]).error).toBeDefined();
});

it('email case: an open line holds a passed check for a person, whatever switch #3 says', async () => {
  CaseRequest.findAll.mockResolvedValue(open);
  await documentChecking.persistOutcome({ id: 'c1', currentStatus: 'READY_FOR_DOCUMENT_CHECKING' }, { outcome: 'DOCUMENT_CHECKED', result: passed });
  expect(Case.update.mock.calls[0][0]).toMatchObject({ currentStatus: 'DOCUMENTS_UNSURE' });
  expect(Case.update.mock.calls[0][0].documentCheckResult.checklist).toEqual([expect.objectContaining({ code: 'PERSON_REQUEST' })]);
  expect(CaseEvent.create.mock.calls[0][0].message).toContain(LINE);

  jest.clearAllMocks();
  CaseRequest.findAll.mockResolvedValue([]);
  await documentChecking.persistOutcome({ id: 'c1', currentStatus: 'READY_FOR_DOCUMENT_CHECKING' }, { outcome: 'DOCUMENT_CHECKED', result: passed });
  expect(Case.update.mock.calls[0][0]).toMatchObject({ currentStatus: 'MEMBER_VERIFIED' });
});

it('API case: an open line holds a passed check before the IAS revision', async () => {
  CaseRequest.findAll.mockResolvedValue(open);
  documentChecking.checkCase.mockResolvedValue({ outcome: 'DOCUMENT_CHECKED', result: passed });
  const out = await apiDocumentJob.process({ caseRecord: { id: 'c1', source: 'API' }, input: { 'api-claim-recognition': { extractedFields: {} } } });
  expect(out.nextStatus).toBe('API_DOCUMENTS_UNSURE');
  expect(out.message).toContain(LINE);
});

it('shown apart from the system checklist (area "reviewer"), as the review point "Reviewer checklist open"; in the customer email after the missing documents', () => {
  const result = withRequests(failed, open);
  const summary = buildAssessmentSummary({ documentCheckResult: result });
  expect(summary.reviewPoints).toEqual(expect.arrayContaining([expect.objectContaining({ decision: 'Reviewer checklist', area: 'reviewer', reason: 'Reviewer checklist open' })]));
  expect(summary.lines.filter((l) => l.area === 'documents').map((l) => l.decision)).not.toContain('Reviewer checklist');
  expect(emailFor(result).payload.issues).toEqual(['No Medical Report(s)', LINE]);
  expect(render('MISSING_DOCUMENTS', emailFor(result).payload).bodyText).toContain(`2. ${LINE}`);
  // A new line is a new list, so it is not taken for a repeat of the last email.
  expect(emailFor(result).dedupeKey).not.toBe(emailFor(failed).dedupeKey);
  expect(emailFor(passed)).toBeNull();
  // The same question closed and asked again is a new question; the same open line is not.
  const again = [{ ...open[0], id: 'r9' }];
  expect(emailFor(withRequests(failed, again)).dedupeKey).not.toBe(emailFor(result).dedupeKey);
  expect(emailFor(withRequests(failed, open)).dedupeKey).toBe(emailFor(result).dedupeKey);
});

it('the team email: the customer was asked for the lines; with customer emails off, the team asks', async () => {
  const { subject, bodyText } = render('DOCUMENTS_INCOMPLETE', { caseId: 'c1', claimNo: 'CL1', issues: [], requested: [LINE] });
  expect(subject).toBe('(ULINK AI) Information requested from the customer — Claim CL1 — 1 line');
  expect(bodyText).toContain('the customer has been asked for it');
  expect(bodyText).toContain(`1. ${LINE}`);

  const { getSettings } = require('../modules/settings/settings');
  Setting.findAll.mockResolvedValueOnce([{ key: 'emailCustomerForDocuments', value: false }]);
  await getSettings();
  const off = render('DOCUMENTS_INCOMPLETE', { caseId: 'c1', claimNo: 'CL1', issues: [], requested: [LINE] });
  await getSettings();
  expect(off.subject).toContain('Contact the customer');
  expect(off.bodyText).toContain('please contact the customer about it');
});

describe('POST /api/cases/:id/request-information', () => {
  const res = () => { const r = { status: jest.fn(() => r), json: jest.fn() }; return r; };
  const req = (body) => ({ params: { id: 'c1' }, user: { username: 'ulink', name: 'Ulink' }, body });

  it('API case at "check the AI finding": suspended revision, the customer asked for the line, the team told', async () => {
    Case.findByPk.mockResolvedValue({ id: 'c1', source: 'API', claimNo: 'CL1', currentStatus: 'API_DOCUMENTS_UNSURE', toJSON: () => ({ id: 'c1', source: 'API', claimNo: 'CL1' }) });
    ApiCaseStep.findAll.mockResolvedValue([{ job: 'api-document-checking', status: 'DONE', createdAt: '2026-10-16T01:00:00Z', output: { outcome: 'DOCUMENT_CHECKED', documentCheckResult: passed, checkedAt: 'T' } }]);
    CaseRequest.findAll.mockResolvedValueOnce([]).mockResolvedValue(open); // none open before, the new line after
    const r = res();
    await requestInformation(req({ add: [LINE], comment: 'eye test record has no date' }), r);

    expect(r.json).toHaveBeenCalledWith({ caseId: 'c1', previousStatus: 'API_DOCUMENTS_UNSURE', currentStatus: 'API_INCOMPLETE' });
    expect(CaseRequest.bulkCreate).toHaveBeenCalledWith([{ caseId: 'c1', text: LINE, createdBy: 'Ulink (ulink)' }], { transaction: 'tx' });
    const [checkStep, reviewStep] = ApiCaseStep.create.mock.calls.map((c) => c[0]);
    expect(checkStep).toMatchObject({ job: 'api-document-checking', output: { outcome: 'INCOMPLETE', email: { taskType: 'MISSING_DOCUMENTS', audience: 'customer', payload: { issues: [LINE] } } } });
    expect(reviewStep.output.email).toMatchObject({ taskType: 'DOCUMENTS_INCOMPLETE', audience: 'internal', payload: { requested: [LINE], issues: [] } });
  });

  it('email case at "check before emailing": the AI items and the lines to the customer, the lines to the team too', async () => {
    Case.findByPk.mockResolvedValue({ id: 'c1', source: 'EMAIL', currentStatus: 'DOCUMENTS_REVIEW', documentCheckResult: failed });
    CaseRequest.findAll.mockResolvedValueOnce([]).mockResolvedValue(open);
    await requestInformation(req({ add: [LINE], comment: 'eye test record has no date' }), res());
    const tasks = queueDedupedTask.mock.calls.map((c) => c[1]);
    expect(tasks.find((t) => t.taskType === 'MISSING_DOCUMENTS').payload.issues).toEqual(['No Medical Report(s)', LINE]);
    expect(tasks.find((t) => t.taskType === 'DOCUMENTS_INCOMPLETE').payload.requested).toEqual([LINE]);
  });

  it('API case at the claim preparation stop: the line is saved, the case stays, the copy on the check result is refreshed', async () => {
    const atPreparation = { id: 'c1', source: 'API', claimNo: 'CL1', currentStatus: 'API_PREPARATION_REVIEW', toJSON: () => ({ id: 'c1', source: 'API', claimNo: 'CL1' }) };
    const lastCheck = { job: 'api-document-checking', status: 'DONE', createdAt: '2026-10-16T01:00:00Z', output: { outcome: 'INCOMPLETE', documentCheckResult: failed, checkedAt: 'T' } };
    Case.findByPk.mockResolvedValue(atPreparation);
    ApiCaseStep.findAll.mockResolvedValue([lastCheck]);
    ApiCaseStep.findOne.mockResolvedValue(lastCheck);
    CaseRequest.findAll.mockResolvedValueOnce([]).mockResolvedValueOnce([]).mockResolvedValue(open);
    const r = res();
    await requestInformation(req({ add: [LINE], comment: 'eye test record has no date' }), r);

    expect(r.json).toHaveBeenCalledWith({ caseId: 'c1', previousStatus: 'API_PREPARATION_REVIEW', currentStatus: 'API_PREPARATION_REVIEW' });
    expect(Case.update.mock.calls[0][0]).toEqual({ currentStatus: 'API_PREPARATION_REVIEW' }); // not marked for the review lane
    const [copy, ...rest] = ApiCaseStep.create.mock.calls.map((c) => c[0]);
    expect(rest).toEqual([]); // no new check outcome and no team email: the suspended revision sends it
    expect(copy).toMatchObject({ job: 'api-document-checking', input: { reviewerChecklist: true }, output: { outcome: 'INCOMPLETE', email: null } });
    expect(copy.output.unasked).toEqual([LINE]);
    expect(copy.output.documentCheckResult.checklist).toEqual([expect.objectContaining({ code: 'PERSON_REQUEST' })]);

    // Removing the last line is allowed here: there is no confirm to let the case go on.
    jest.clearAllMocks();
    CaseRequest.findAll.mockResolvedValue(open);
    const r2 = res();
    await requestInformation(req({ remove: ['r1'], comment: 'date found on page 2' }), r2);
    expect(r2.json).toHaveBeenCalledWith(expect.objectContaining({ currentStatus: 'API_PREPARATION_REVIEW' }));
  });

  describe('while the case waits for the customer, or after a reply with no file (owner, 2026-12-29)', () => {
    const NO_DOCS = expect.stringContaining('did not receive any claim documents');
    const ask = async (currentStatus, steps, target) => {
      Case.findByPk.mockResolvedValue({ id: 'c1', source: 'API', claimNo: 'CL1', currentStatus, toJSON: () => ({ id: 'c1', source: 'API', claimNo: 'CL1', currentStatus }) });
      ApiCaseStep.findAll.mockResolvedValue(steps);
      CaseRequest.findAll.mockResolvedValueOnce([]);
      if (target === currentStatus) CaseRequest.findAll.mockResolvedValueOnce([]); // read again under the row lock
      CaseRequest.findAll.mockResolvedValue(open);
      const r = res();
      await requestInformation(req({ add: [LINE], comment: 'a new question' }), r);
      return { answer: r.json.mock.calls[0][0], steps: ApiCaseStep.create.mock.calls.map((c) => c[0]), update: Case.update.mock.calls[0][0] };
    };
    const check = { job: 'api-document-checking', status: 'DONE', createdAt: '2026-12-01T00:00:00Z', output: { outcome: 'INCOMPLETE', documentCheckResult: failed } };
    const held = (releaseTo) => ({ job: 'api-reply-intake', status: 'DONE', createdAt: '2026-12-02T00:00:00Z', output: { heldEmail: { payload: { issues: ['x'] } }, releaseTo } });

    it.each([['API_CLAIM_SUSPENDED', [check]], ['API_REQUEST_REVIEW', [check, held('API_CLAIM_SUSPENDED')]]])('%s: the customer is asked, and the claim is revised again with suspense', async (status, steps) => {
      const out = await ask(status, steps);
      expect(out.answer.currentStatus).toBe('API_INCOMPLETE');
      expect(out.update.reviewPendingAt).toBeInstanceOf(Date);
      expect(out.steps[0]).toMatchObject({ job: 'api-document-checking', output: { outcome: 'INCOMPLETE', email: { audience: 'customer', payload: { issues: ['No Medical Report(s)', LINE] } } } });
    });

    it.each([['API_NO_DOCUMENTS', []], ['API_REQUEST_REVIEW', [held('API_NO_DOCUMENTS')]]])('%s with no documents: one email with the question, no document check and no IAS call', async (status, steps) => {
      const out = await ask(status, steps, 'API_NO_DOCUMENTS');
      expect(require('../jobs/jobLock').acquire).toHaveBeenCalledWith('api-email-sender'); // at once
      expect(out.answer.currentStatus).toBe('API_NO_DOCUMENTS');
      expect(out.update).toEqual({ currentStatus: 'API_NO_DOCUMENTS' }); // not marked for the review lane
      expect(out.steps).toHaveLength(1);
      expect(out.steps[0]).toMatchObject({ job: 'case-review', output: { email: { taskType: 'MISSING_DOCUMENTS', audience: 'customer', payload: { issues: [NO_DOCS, LINE] } } } });
    });

    it('documents a person overrode are not asked for again', async () => {
      CaseEvent.findAll.mockResolvedValueOnce([{ reasonCode: 'MANUAL_OVERRIDE', prevStatus: 'API_DOCUMENTS_REVIEW', createdAt: 'T', message: 'x' }]);
      const { steps } = await ask('API_CLAIM_SUSPENDED', [check]);
      expect(steps[0].output.email.payload.issues).toEqual([LINE]);
      expect(steps[1].output.email.payload.issues).toEqual([]); // the team notice says the same
    });

    it('an amount check failed on its own is asked for only when a person asked the customer about it before', async () => {
      const amount = { passed: false, issues: ['Amounts differ'], details: [{ code: 'VOUCHER_AMOUNT_MISMATCH' }], checklist: [] };
      const amountCheck = { ...check, output: { outcome: 'INCOMPLETE', documentCheckResult: amount } };
      expect((await ask('API_CLAIM_SUSPENDED', [amountCheck])).steps[0].output.email.payload.issues).toEqual([LINE]);
      jest.clearAllMocks();
      const released = { job: 'case-review', status: 'DONE', createdAt: '2026-12-01T01:00:00Z', output: { email: { taskType: 'MISSING_DOCUMENTS', payload: { issues: ['Amounts differ'] } } } };
      expect((await ask('API_CLAIM_SUSPENDED', [amountCheck, released])).steps[0].output.email.payload.issues).toEqual(['Amounts differ', LINE]);
    });

    it('two saves at the same moment: the second one is refused', async () => {
      Case.findByPk.mockResolvedValue({ id: 'c1', source: 'EMAIL', currentStatus: 'INCOMPLETE', documentCheckResult: failed });
      CaseRequest.findAll.mockResolvedValueOnce([]).mockResolvedValue(open); // the other save committed between the reads
      const r = res();
      await requestInformation(req({ add: [LINE], comment: 'a new question' }), r);
      expect(r.status).toHaveBeenCalledWith(409);
      expect(CaseRequest.bulkCreate).not.toHaveBeenCalled();
    });

    it('email case: stays INCOMPLETE, and the email goes out at once', async () => {
      Case.findByPk.mockResolvedValue({ id: 'c1', source: 'EMAIL', currentStatus: 'INCOMPLETE', documentCheckResult: failed });
      CaseRequest.findAll.mockResolvedValueOnce([]).mockResolvedValueOnce([]).mockResolvedValue(open);
      const r = res();
      await requestInformation(req({ add: [LINE], comment: 'a new question' }), r);
      expect(r.json).toHaveBeenCalledWith({ caseId: 'c1', previousStatus: 'INCOMPLETE', currentStatus: 'INCOMPLETE' });
      expect(queueDedupedTask.mock.calls.map((c) => c[1]).find((t) => t.taskType === 'MISSING_DOCUMENTS').payload.issues).toEqual(['No Medical Report(s)', LINE]);
      expect(require('../jobs/jobLock').acquire).toHaveBeenCalledWith('email-sender-document-checking');
    });

    it('the review page adds lines with its findings only at the document review stops', async () => {
      const { requestsInfo } = require('../modules/case-requests/requests');
      const at = async (currentStatus) => { const { allowed, stays, withFindings } = await requestsInfo({ id: 'c1', currentStatus }); return [allowed, stays, withFindings]; };
      expect(await at('API_DOCUMENTS_REVIEW')).toEqual([true, false, true]);
      expect(await at('API_PREPARATION_REVIEW')).toEqual([true, true, false]);
      expect(await at('INCOMPLETE')).toEqual([true, false, false]);
      expect(await at('API_CLAIM_REVISED')).toEqual([false, false, false]);
    });
  });

  it('refused away from the documents review statuses, without lines, or without a comment', async () => {
    Case.findByPk.mockResolvedValue({ id: 'c1', source: 'API', currentStatus: 'API_CLAIM_REVISED', toJSON: () => ({ id: 'c1' }) });
    const r = res();
    await requestInformation(req({ add: [LINE], comment: 'why not' }), r);
    expect(r.status).toHaveBeenCalledWith(400);
    for (const body of [{ add: [], comment: 'why not' }, { add: [LINE] }]) {
      const r2 = res();
      await requestInformation(req(body), r2);
      expect(r2.status).toHaveBeenCalledWith(400);
    }
  });
});

it('a requested line is not offered as a check to correct', () => {
  const { correctionOptions } = require('../modules/ai-feedback/corrections');
  expect(correctionOptions({}, withRequests(passed, open)).some((o) => o.item === 'PERSON_REQUEST')).toBe(false);
});

describe('reviewer checklist rows (SYSTEM_4 E4-29)', () => {
  const res = () => { const r = { status: jest.fn(() => r), json: jest.fn() }; return r; };
  const req = (body, params = {}) => ({ params: { id: 'c1', ...params }, user: { username: 'ulink', name: 'Ulink' }, body });
  const emailCase = { id: 'c1', source: 'EMAIL', currentStatus: 'DOCUMENTS_UNSURE', documentCheckResult: withRequests(passed, open) };

  it('the closed_as list matches the table constraint', () => {
    const migration = require('fs').readFileSync(require('path').join(__dirname, '../db/migrations/20261016140000-case-requests-closed-as.js'), 'utf8');
    const inSql = migration.match(/closed_as IN \(([^)]*)\)/)[1].replace(/'/g, '').split(', ');
    const { CLOSED_AS } = require('fs').readFileSync(require('path').join(__dirname, '../db/models/caseRequest.js'), 'utf8')
      .match(/const CLOSED_AS = \[([^\]]*)\]/).slice(1).reduce((_, list) => ({ CLOSED_AS: list.replace(/'/g, '').split(', ') }), {});
    expect(CLOSED_AS).toEqual(inSql);
  });

  it('a request applies only the change: removed lines closed as removed, the others kept', async () => {
    Case.findByPk.mockResolvedValue(emailCase);
    CaseRequest.findAll.mockResolvedValue([...open, { id: 'r2', text: 'Old line', createdBy: 'X', createdAt: 'T' }]);
    const r = res();
    await requestInformation(req({ add: ['New line'], remove: ['r2'], comment: 'r2 no longer needed' }), r);
    expect(r.json).toHaveBeenCalledWith(expect.objectContaining({ currentStatus: 'INCOMPLETE' }));
    expect(CaseRequest.update).toHaveBeenCalledWith(expect.objectContaining({ closedAs: 'removed' }), expect.objectContaining({ where: expect.objectContaining({ caseId: 'c1' }) }));
    expect(CaseRequest.update).toHaveBeenCalledTimes(1);
    expect(CaseRequest.bulkCreate).toHaveBeenCalledWith([{ caseId: 'c1', text: 'New line', createdBy: 'Ulink (ulink)' }], { transaction: 'tx' });
  });

  it('does not add a line that is already open', async () => {
    Case.findByPk.mockResolvedValue(emailCase);
    CaseRequest.findAll.mockResolvedValue(open);
    const r = res();
    await requestInformation(req({ add: [LINE], comment: 'same line again' }), r);
    expect(r.status).toHaveBeenCalledWith(400);
  });

  it('refuses a change that removes every line, or a line that is no longer open', async () => {
    Case.findByPk.mockResolvedValue(emailCase);
    CaseRequest.findAll.mockResolvedValue(open);
    const r = res();
    await requestInformation(req({ remove: ['r1'], comment: 'all fine' }), r);
    expect(r.status).toHaveBeenCalledWith(400);
    const r2 = res();
    await requestInformation(req({ remove: ['gone'], comment: 'all fine' }), r2);
    expect(r2.status).toHaveBeenCalledWith(409);
  });

  it('email case, every document there: the line alone still goes to the customer', async () => {
    Case.findByPk.mockResolvedValue({ ...emailCase, documentCheckResult: passed });
    CaseRequest.findAll.mockResolvedValueOnce([]).mockResolvedValue(open);
    await requestInformation(req({ add: [LINE], comment: 'date missing' }), res());
    expect(queueDedupedTask.mock.calls.map((c) => c[1]).find((t) => t.taskType === 'MISSING_DOCUMENTS').payload.issues).toEqual([LINE]);
  });

  it('a line marked done is dropped from a request written before; nothing left: null', async () => {
    CaseRequest.findAll.mockResolvedValue([{ ...open[0], doneAt: 'T' }]);
    expect((await withoutClosedLines('c1', emailFor(withRequests(failed, open)))).payload.issues).toEqual(['No Medical Report(s)']);
    expect(await withoutClosedLines('c1', emailFor(withRequests(passed, open)))).toBeNull();
    // Closed, then asked again with the same text: still asked.
    CaseRequest.findAll.mockResolvedValue([{ ...open[0], doneAt: 'T' }, open[0]]);
    expect((await withoutClosedLines('c1', emailFor(withRequests(passed, open)))).payload.issues).toEqual([LINE]);
  });

  it('the draft shows the documents again when they are checked after an override', async () => {
    Case.findByPk.mockResolvedValue({ id: 'c1', source: 'EMAIL', documentCheckResult: failed });
    CaseEvent.findAll.mockResolvedValueOnce([{ reasonCode: 'MANUAL_OVERRIDE', prevStatus: 'DOCUMENTS_REVIEW', createdAt: '2026-12-01T00:00:00Z', message: 'x' }]);
    CaseEvent.findOne.mockResolvedValueOnce({ createdAt: '2026-12-02T00:00:00Z' });
    const r = res();
    await getEmailDraft(req({ lines: [] }), r);
    expect(r.json.mock.calls[0][0].system).toEqual(['No Medical Report(s)']);
  });

  it('the held team notice: its draft has the lines too', () => {
    const { bodyText } = render('DOCUMENTS_INCOMPLETE', { caseId: 'c1', issues: ['No Medical Report(s)'], held: ['x'], draftItems: ['No Medical Report(s)', LINE] });
    expect(bodyText).toContain(`2. ${LINE}`);
  });

  it('Done closes one line as done, refreshes the copy on the check result, and does not move the case', async () => {
    Case.findByPk.mockResolvedValueOnce(emailCase).mockResolvedValueOnce({ id: 'c1', documentCheckResult: emailCase.documentCheckResult });
    CaseRequest.findAll.mockResolvedValueOnce(open).mockResolvedValueOnce([]);
    CaseRequest.update.mockResolvedValue([1]);
    const r = res();
    await markRequestDone(req({ comment: 'eye test record dated, page 2' }, { requestId: 'r1' }), r);
    expect(r.json).toHaveBeenCalledWith({ caseId: 'c1', requestId: 'r1', closedAs: 'done' });
    expect(CaseRequest.update.mock.calls[0][0]).toMatchObject({ closedAs: 'done', doneBy: 'Ulink (ulink)' });
    const refreshed = Case.update.mock.calls.find((c) => c[0].documentCheckResult)[0].documentCheckResult;
    expect(refreshed.checklist.find((c) => c.code === 'PERSON_REQUEST')).toBeUndefined();
    expect(Case.update.mock.calls.some((c) => c[0].currentStatus)).toBe(false);
  });

  it('the email draft: the approved template with the open system items and the reviewer lines; none once overridden', async () => {
    Case.findByPk.mockResolvedValue({ id: 'c1', source: 'EMAIL', documentCheckResult: failed });
    const r = res();
    await getEmailDraft(req({ lines: [LINE] }), r);
    const draft = r.json.mock.calls[0][0];
    expect(draft).toMatchObject({ system: ['No Medical Report(s)'], reviewer: [LINE] });
    expect(draft.text).toContain('Dear Valued Customer');
    expect(draft.text).toContain('No Medical Report(s)');
    expect(draft.text).toContain(LINE);

    CaseEvent.findAll.mockResolvedValueOnce([{ reasonCode: 'MANUAL_OVERRIDE', prevStatus: 'DOCUMENTS_REVIEW', createdAt: 'T', message: 'Overridden by X — y: z' }]);
    const r2 = res();
    await getEmailDraft(req({ lines: [] }), r2);
    expect(r2.json.mock.calls[0][0]).toEqual({ system: [], reviewer: [], text: null });
  });

  it('the review queue files a held case under "Reviewer checklist open", before "AI unsure"', () => {
    const entry = queueEntry('DOCUMENTS_UNSURE', { documentCheckResult: withRequests(passed, open) });
    expect(entry.reason).toBe('Reviewer checklist open');
  });
});
