// api-email-sender: sends what API jobs asked for with the email flow's templates, starts the
// case's thread with the first email and replies in it afterwards, puts the tpaCaseNumber in
// every subject, skips a repeat of the last email of the same type, and records failures for a
// retry. Models and the SMTP channel are in-memory; the templates are the real ones.

jest.mock('../config', () => ({
  apiEmail: { customerEmail: 'customer@test', batchLimit: 20 },
  emailSender: { internalReviewEmail: 'ops@test' },
  smtp: { user: 'mailbox@test', fromAddr: 'claims@test' },
  channel: { driver: 'imap' },
}));
jest.mock('../modules/settings/settings', () => ({ ...jest.requireActual('../modules/settings/settings'), getSettings: jest.fn(async () => ({ apiMemberOwnEmail: false, emailTeamForApiCases: true })) }));
jest.mock('../channels', () => {
  let n = 0;
  const sendReply = jest.fn(async () => ({ messageId: `<m${(n += 1)}@test>` }));
  // One mock for both senders; the third argument says which one was called.
  // saveDraft: the Freshdesk channel keeps a held request as a draft (a private note on the ticket).
  const saveDraft = jest.fn(async () => ({ messageId: 'fd-conv:9' }));
  return { sendReply, saveDraft, getChannelAdapter: () => ({ sendReply: (s, r) => sendReply(s, r, 'channel'), saveDraft }) };
});
jest.mock('../channels/imapSmtpChannel', () => ({ sendReply: (s, r) => require('../channels').sendReply(s, r, 'smtp') }));
jest.mock('../db/models', () => {
  const { Sequelize } = jest.requireActual('sequelize');
  // caseSteps: the case's job outputs that apiCaseView reads (the member's own address).
  const state = { requests: [], steps: [], threads: [], messages: [], events: [], caseSteps: [] };
  const withUpdate = (row) => Object.assign(row, { update: jest.fn(async (f) => Object.assign(row, f)) });
  return {
    state,
    Sequelize,
    sequelize: { transaction: (fn) => fn({}) },
    Case: { findByPk: jest.fn(async (id) => ({ id, claimNo: '2604050015', tpaCaseNumber: 'STEVENEVERHILLC58' })) },
    ClaimRoute: { findOne: jest.fn(async () => ({ ccEmail: 'cc@test' })) },
    CaseEvent: {
      create: jest.fn(async (row) => state.events.push(row)),
      findOne: jest.fn(async ({ where }) => state.events.find((e) => e.caseId === where.caseId && e.newStatus === where.newStatus && e.rawRef === where.rawRef) ?? null),
    },
    EmailThread: {
      findAll: jest.fn(async ({ where }) => state.threads.filter((t) => t.caseId === where.caseId)),
      findOne: jest.fn(async ({ where }) => state.threads.find((t) => t.caseId === where.caseId) ?? null),
      create: jest.fn(async (row) => { const t = { id: `thread-${state.threads.length + 1}`, ...row }; state.threads.push(t); return t; }),
    },
    EmailMessage: {
      // Honors the conversation filter: internal = { direction, toAddr }; customer = Op.or of inbound / outbound-to-customer.
      findOne: jest.fn(async (query) => {
        const { where } = query;
        const { Op } = Sequelize;
        const or = where[Op.or];
        // The answered-since query: a customer reply after a time, in any of the case's threads.
        if (where.receivedAt) return state.messages.find((m) => where.threadId.includes(m.threadId) && m.direction === 'inbound' && m.receivedAt > where.receivedAt[Op.gt]) ?? null;
        // subject: { like | notLike: '(ULINK AI) %' }, the team side's prefix.
        const team = (m) => (m.subject || '').startsWith('(ULINK AI) ');
        const subjectOk = (m, s) => !s || (s[Op.like] ? team(m) : !team(m));
        const ticketOk = (m) => !where.messageId || (m.messageId || '').startsWith('fd-ticket:');
        const matches = (m) => m.threadId === where.threadId && ticketOk(m) && (or
          ? or.some((c) => m.direction === c.direction && (!c.toAddr || m.toAddr === c.toAddr) && subjectOk(m, c.subject))
          : m.direction === where.direction && (!('toAddr' in where) || m.toAddr === where.toAddr) && subjectOk(m, where.subject));
        const oldestFirst = query.order?.[0]?.[1] === 'ASC';
        return (oldestFirst ? state.messages : [...state.messages].reverse()).find(matches) ?? null;
      }),
      create: jest.fn(async (row) => state.messages.push(row)),
    },
    ApiCaseStep: {
      // Two queries: the pending requests (job is a list of source jobs), and this job's own rows.
      findAll: jest.fn(async ({ where }) => (!where.job ? state.caseSteps.filter((s) => s.caseId === where.caseId) : Array.isArray(where.job)
        ? state.requests.filter((r) => !state.steps.some((s) => s.status === 'DONE' && s.input.sourceStepId === r.id))
        : [...state.steps].reverse().filter((s) => s.caseId === where.caseId && s.job === where.job && s.status === where.status))),
      findOne: jest.fn(async ({ where }) => state.steps.find((s) => s.caseId === where.caseId && s.status === where.status && s.job === where.job
        && (!where.createdAt || s.createdAt > where.createdAt[Sequelize.Op.gt])) ?? null),
      create: jest.fn(async (row) => { const step = withUpdate({ ...row }); state.steps.push(step); return step; }),
    },
  };
});

const { state } = require('../db/models');
const { sendReply } = require('../channels');
const { run, subjectFor } = require('../modules/api-email-sender/service');

const request = (id, email) => ({ id, caseId: 'case-1', job: 'api-document-checking', status: 'DONE', output: { email } });
const missingDocs = (issues) => ({ taskType: 'MISSING_DOCUMENTS', audience: 'customer', payload: { issues }, dedupeKey: [...issues].sort().join('|') });

beforeEach(() => {
  jest.clearAllMocks();
  Object.values(state).forEach((rows) => { rows.length = 0; });
});

it('sends the first email as a new email and starts the case thread', async () => {
  state.requests.push(request('step-1', missingDocs(['No Medical Report(s)'])));

  expect(await run()).toEqual({ sent: 1, skipped: 0, errors: [] });

  const [submission, reply] = sendReply.mock.calls[0];
  expect(submission).toEqual({ messageId: null, references: null }); // no In-Reply-To: a new email
  expect(reply).toMatchObject({ to: 'customer@test', cc: 'cc@test', subject: 'AYA SOMPO - API Reimbursement Claim Submission [] [] [] (Ref: STEVENEVERHILLC58)' });
  expect(reply.bodyText).toContain('1. No Medical Report(s)'); // the email flow's own MISSING_DOCUMENTS template
  expect(state.threads).toEqual([expect.objectContaining({ caseId: 'case-1', firstMessageId: '<m1@test>' })]);
  expect(state.messages[0]).toMatchObject({ threadId: 'thread-1', direction: 'outbound', messageId: '<m1@test>', inReplyTo: null });
  expect(state.steps[0]).toMatchObject({ job: 'api-email-sender', status: 'DONE', input: { sourceStepId: 'step-1' }, output: { messageId: '<m1@test>' } });
});

it('replies in the same thread afterwards, and sends internal emails to the internal address', async () => {
  state.requests.push(request('step-1', missingDocs(['No Medical Report(s)'])));
  await run();
  state.requests.push({ ...request('step-2', {
    taskType: 'MEMBER_VERIFY_ISSUE', audience: 'internal', payload: { caseId: 'case-1', reasonCode: 'MEMBER_NOT_FOUND', reason: 'x' }, dedupeKey: 'MEMBER_NOT_FOUND',
  }), job: 'api-member-verification' });

  await run();

  const [submission, reply] = sendReply.mock.calls[1];
  expect(submission).toEqual({ messageId: null, references: null }); // internal side starts its own chain (S19)
  expect(reply.to).toBe('ops@test');
  expect(sendReply.mock.calls.map((c) => c[2])).toEqual(['channel', 'smtp']); // customer on the channel, internal by SMTP
  expect(reply.subject).toMatch(/Member verification hold .* \(Ref: STEVENEVERHILLC58\)$/);
  expect(state.threads).toHaveLength(1);
});

it('sends the settlement report by SMTP, so on Freshdesk it never opens a ticket (plan decision 3)', async () => {
  state.requests.push({ ...request('step-1', { taskType: 'CSR_REPORT', audience: 'customer', payload: { csrFilePath: '/csr/CSR-1.pdf', claimNo: '2604050015' }, dedupeKey: 'CSR-1.pdf' }), job: 'api-claim-stp' });

  await run();

  expect(sendReply.mock.calls.map((c) => c[2])).toEqual(['smtp']);
  expect(sendReply.mock.calls[0][1].to).toBe('customer@test');
});

it('an SMTP email after a Freshdesk ticket starts its own chain (a Freshdesk id is no Message-ID)', async () => {
  state.threads.push({ id: 'thread-1', caseId: 'case-1' });
  state.messages.push({ threadId: 'thread-1', direction: 'outbound', toAddr: 'customer@test', messageId: 'fd-ticket:7', referencesHeader: null });
  state.requests.push({ ...request('step-1', { taskType: 'CSR_REPORT', audience: 'customer', payload: { csrFilePath: '/csr/CSR-1.pdf', claimNo: '2604050015' }, dedupeKey: 'CSR-1.pdf' }), job: 'api-claim-stp' });

  await run();

  expect(sendReply.mock.calls[0][0]).toEqual({ messageId: null, references: null });
  expect(sendReply.mock.calls[0][2]).toBe('smtp');
});

describe('a team notice on Freshdesk (owner, 2026-12-21)', () => {
  const config = require('../config');
  const notice = (id) => ({ ...request(id, {
    taskType: 'MEMBER_VERIFY_ISSUE', audience: 'internal', payload: { caseId: 'case-1', reasonCode: 'MEMBER_NOT_FOUND', reason: 'x' }, dedupeKey: id,
  }), job: 'api-member-verification' });
  beforeEach(() => { config.channel.driver = 'freshdesk'; });
  afterAll(() => { config.channel.driver = 'imap'; });

  it('only a customer request carries the fields for a new ticket (production makes them mandatory)', async () => {
    state.requests.push(request('step-1', missingDocs(['No Medical Report(s)'])));
    await run();
    expect(sendReply.mock.calls[0][1].newTicket).toMatchObject({ type: 'Claim Submission', fields: { cf_company_name: 'NA', cf_claim_number: '2604050015' } });
    state.requests.push(notice('step-2'));
    await run();
    expect(sendReply.mock.calls[1][1]).not.toHaveProperty('newTicket');
  });

  it('is a private note on the case ticket once the case has one', async () => {
    state.threads.push({ id: 'thread-1', caseId: 'case-1' });
    state.messages.push({ threadId: 'thread-1', direction: 'outbound', toAddr: 'customer@test', messageId: 'fd-ticket:7', referencesHeader: null });
    state.messages.push({ threadId: 'thread-1', direction: 'outbound', toAddr: 'customer@test', messageId: 'fd-conv:8', referencesHeader: 'fd-ticket:7' });
    state.requests.push(notice('step-1'));

    expect(await run()).toEqual({ sent: 1, skipped: 0, errors: [] });

    const [submission, reply, sender] = sendReply.mock.calls[0];
    expect(sender).toBe('channel');
    expect(submission).toEqual({ messageId: 'fd-ticket:7', references: null });
    expect(reply).toMatchObject({ to: 'ops@test', internal: true });
    expect(reply.subject).toMatch(/^\(ULINK AI\) /); // the row stays on the team side
  });

  describe('team emails for API cases switched off (the default, owner 2026-12-28)', () => {
    const { getSettings } = require('../modules/settings/settings');
    const { DEFAULTS } = jest.requireActual('../modules/settings/settings');
    beforeEach(() => getSettings.mockResolvedValue(DEFAULTS));
    afterAll(() => getSettings.mockResolvedValue({ apiMemberOwnEmail: false, emailTeamForApiCases: true }));

    it('no ticket: the team is not emailed; the settlement report still is', async () => {
      state.requests.push(notice('step-1'));
      state.requests.push({ ...request('step-2', { taskType: 'CSR_REPORT', audience: 'customer', payload: { csrFilePath: '/csr/CSR-1.pdf', claimNo: '1' }, dedupeKey: 'c' }), job: 'api-claim-stp' });
      expect(await run()).toEqual({ sent: 1, skipped: 1, errors: [] });
      expect(sendReply.mock.calls.map(([, reply]) => reply.to)).toEqual(['customer@test']);
    });

    it('the released request opens the ticket, then the AI summary is a private note on it', async () => {
      sendReply.mockResolvedValueOnce({ messageId: 'fd-ticket:7' });
      state.requests.push(request('step-1', missingDocs(['No Medical Report(s)'])));
      state.requests.push({ ...request('step-2', { taskType: 'DOCUMENTS_INCOMPLETE', audience: 'internal', payload: { caseId: 'case-1', issues: ['No Medical Report(s)'], assessment: 'AI SUMMARY TEXT' }, dedupeKey: 'x' }), job: 'api-claim-revision' });
      expect(await run()).toEqual({ sent: 2, skipped: 0, errors: [] });
      const [submission, reply, sender] = sendReply.mock.calls[1];
      expect(submission.messageId).toBe('fd-ticket:7');
      expect(reply).toMatchObject({ internal: true, bodyText: expect.stringContaining('AI SUMMARY TEXT') });
      expect(sender).toBe('channel');
    });

    it('the customer email failed: the notice waits for the ticket instead of being skipped', async () => {
      sendReply.mockRejectedValueOnce(new Error('Freshdesk down'));
      state.requests.push(request('step-1', missingDocs(['No Medical Report(s)'])));
      state.requests.push(notice('step-2'));
      expect(await run()).toMatchObject({ sent: 0, skipped: 0, errors: [{ sourceStepId: 'step-1' }] });
      sendReply.mockResolvedValueOnce({ messageId: 'fd-ticket:7' });
      expect(await run()).toEqual({ sent: 2, skipped: 0, errors: [] });
      expect(sendReply.mock.calls.at(-1)[1].internal).toBe(true);
    });
  });

  it('goes by SMTP while the case has no ticket', async () => {
    state.requests.push(notice('step-1'));

    await run();

    const [, reply, sender] = sendReply.mock.calls[0];
    expect(sender).toBe('smtp');
    expect(reply.internal).toBeUndefined();
  });
});

it('customer document emails switched off: the request is skipped for good, team emails still go out', async () => {
  const { getSettings } = require('../modules/settings/settings');
  getSettings.mockResolvedValue({ emailCustomerForDocuments: false, emailTeamForApiCases: true });
  state.requests.push(request('step-1', missingDocs(['No Medical Report(s)'])));
  state.requests.push(request('step-2', { taskType: 'DOCUMENTS_INCOMPLETE', audience: 'internal', payload: { caseId: 'case-1', issues: ['No Medical Report(s)'] }, dedupeKey: 'x' }));
  expect(await run()).toEqual({ sent: 1, skipped: 1, errors: [] });
  expect(sendReply.mock.calls.map(([, reply]) => reply.to)).toEqual(['ops@test']);
  expect(state.events[0]).toMatchObject({ newStatus: 'API_EMAIL_NOT_SENT', message: expect.stringContaining('switched off') });

  // On again: the skipped request stays skipped, and a new release of the same list is sent.
  getSettings.mockResolvedValue({ apiMemberOwnEmail: false, emailTeamForApiCases: true });
  expect(await run()).toEqual({ sent: 0, skipped: 0, errors: [] });
  state.requests.push(request('step-3', missingDocs(['No Medical Report(s)'])));
  expect(await run()).toEqual({ sent: 1, skipped: 0, errors: [] });
});

it('skips an email that repeats the last one of the same type (same dedupe key)', async () => {
  state.requests.push(request('step-1', missingDocs(['No Medical Report(s)'])));
  await run();
  state.requests.push(request('step-2', missingDocs(['No Medical Report(s)'])));
  state.requests.push(request('step-3', missingDocs(['Missing voucher(s)'])));

  expect(await run()).toEqual({ sent: 1, skipped: 1, errors: [] });
  expect(sendReply).toHaveBeenCalledTimes(2);
});

it('records a failure and retries the same request next run', async () => {
  state.requests.push(request('step-1', missingDocs(['No Medical Report(s)'])));
  sendReply.mockRejectedValueOnce(new Error('SMTP down'));

  expect((await run()).errors).toEqual([{ caseId: 'case-1', sourceStepId: 'step-1', error: 'SMTP down' }]);
  expect(state.steps[0]).toMatchObject({ status: 'FAILED', error: 'SMTP down' });

  expect(await run()).toEqual({ sent: 1, skipped: 0, errors: [] });
});

it('keeps the customer chain separate from internal emails, and follows the customer reply (long thread)', async () => {
  state.requests.push(request('step-1', missingDocs(['No Medical Report(s)'])));
  await run();
  const firstCustomerEmail = state.messages[0].messageId;
  state.messages.push({ threadId: 'thread-1', direction: 'outbound', toAddr: 'ops@test', messageId: '<internal@test>' });
  state.messages.push({ threadId: 'thread-1', direction: 'inbound', fromAddr: 'customer@test', messageId: '<reply@cust>', referencesHeader: firstCustomerEmail });
  state.messages.push({ threadId: 'thread-1', direction: 'outbound', toAddr: 'ops@test', messageId: '<internal-2@test>' });
  state.requests.push(request('step-2', missingDocs(['Missing voucher(s)'])));

  await run();

  // Replies to the customer's own reply, not to the newer internal email.
  expect(sendReply.mock.calls[1][0]).toEqual({ messageId: '<reply@cust>', references: firstCustomerEmail });
});

// Every request to the customer waits for a person (owner, 2026-12-14, FRESHDESK_NOTES_PLAN.md Phase 3): a held
// request (heldEmail) is saved once as a draft on the case's Freshdesk ticket, and the team email goes now. No ticket:
// the draft stays in ULINK, because a new ticket would email the member (owner, 2026-12-21).
describe('a request held for a person', () => {
  const config = require('../config');
  const { saveDraft } = require('../channels');
  const held = (id) => ({ ...request(id, { taskType: 'DOCUMENTS_INCOMPLETE', audience: 'internal', payload: { caseId: 'case-1', issues: ['No Medical Report(s)'], held: ['x'] }, dedupeKey: `held|${id}` }), output: {
    email: { taskType: 'DOCUMENTS_INCOMPLETE', audience: 'internal', payload: { caseId: 'case-1', issues: ['No Medical Report(s)'], held: ['x'] }, dedupeKey: `held|${id}` },
    heldEmail: missingDocs(['No Medical Report(s)']),
  } });
  const withTicket = () => {
    state.threads.push({ id: 'thread-1', caseId: 'case-1' });
    state.messages.push({ threadId: 'thread-1', direction: 'outbound', toAddr: 'customer@test', subject: 'AYA SOMPO - API x', messageId: 'fd-ticket:7', referencesHeader: null });
  };
  beforeEach(() => { config.channel.driver = 'freshdesk'; });
  afterAll(() => { config.channel.driver = 'imap'; });

  it('no ticket yet: no draft on Freshdesk, the team email by SMTP, the customer never emailed', async () => {
    state.requests.push(held('step-1'));
    expect(await run()).toEqual({ sent: 1, skipped: 0, errors: [] });
    expect(saveDraft).not.toHaveBeenCalled();
    expect(sendReply.mock.calls.map(([, reply, sender]) => [reply.to, sender])).toEqual([['ops@test', 'smtp']]);
  });

  it('with a ticket: the draft once as a note, and the team email as a private note on the same ticket', async () => {
    withTicket();
    state.requests.push(held('step-1'));
    expect(await run()).toEqual({ sent: 1, skipped: 0, errors: [] });
    expect(saveDraft).toHaveBeenCalledTimes(1);
    expect(saveDraft.mock.calls[0]).toEqual([{ messageId: 'fd-ticket:7', references: null }, expect.objectContaining({ to: 'customer@test', bodyText: expect.stringContaining('1. No Medical Report(s)') })]);
    expect(state.messages.find((m) => m.status === 'draft')).toMatchObject({ toAddr: 'customer@test', messageId: 'fd-conv:9' });
    expect(sendReply.mock.calls.map(([submission, reply, sender]) => [submission.messageId, reply.internal, sender])).toEqual([['fd-ticket:7', true, 'channel']]);

    // A retry of the same request (the team email failed after the draft): no second draft.
    state.steps.length = 0;
    await run();
    expect(saveDraft).toHaveBeenCalledTimes(1);
  });

  it('the release with no ticket opens one with the real request', async () => {
    state.requests.push(held('step-1'));
    await run();
    state.requests.push({ ...request('step-2', missingDocs(['No Medical Report(s)'])), job: 'case-review' });
    await run();
    const [submission, reply, sender] = sendReply.mock.calls[1];
    expect([submission.messageId, reply.to, sender]).toEqual([null, 'customer@test', 'channel']);
    expect(reply.bodyText).toContain('1. No Medical Report(s)');
  });

  it('a release keeps the repeat check: a reminder (its own key) goes out, the same request again does not', async () => {
    state.requests.push(request('step-1', missingDocs(['No Medical Report(s)'])));
    await run();
    state.requests.push({ ...request('step-2', { ...missingDocs(['No Medical Report(s)']), dedupeKey: 'reply:msg-1' }), job: 'case-review' });
    expect(await run()).toEqual({ sent: 1, skipped: 0, errors: [] });
    state.requests.push({ ...request('step-3', { ...missingDocs(['No Medical Report(s)']), dedupeKey: 'reply:msg-1' }), job: 'case-review' });
    expect(await run()).toEqual({ sent: 0, skipped: 1, errors: [] });
    expect(sendReply.mock.calls.map(([, reply]) => reply.to)).toEqual(['customer@test', 'customer@test']);
  });

  it.each([
    ['a reply', () => state.messages.push({ threadId: 'thread-1', direction: 'inbound', messageId: '<r@test>', receivedAt: new Date('2026-12-29T03:00:00Z') })],
    ['documents uploaded on the case page', () => state.steps.push({ caseId: 'case-1', job: 'case-upload', status: 'DONE', input: {}, createdAt: new Date('2026-12-29T03:00:00Z') })],
  ])('the same list goes out again after %s, once (owner, 2026-12-29)', async (_, answer) => {
    const send = async (id) => { state.requests.push({ ...request(id, missingDocs(['No Medical Report(s)'])), job: 'case-review' }); return run(); };
    const sentAt = (at) => { state.steps.filter((s) => s.job === 'api-email-sender').at(-1).createdAt = new Date(at); };
    await send('step-1');
    sentAt('2026-12-29T02:00:00Z');
    answer();
    expect(await send('step-2')).toEqual({ sent: 1, skipped: 0, errors: [] });
    sentAt('2026-12-29T04:00:00Z');
    expect(await send('step-3')).toEqual({ sent: 0, skipped: 1, errors: [] });
  });

  it('a request still waiting to go out is dropped once a person overrides the document check', async () => {
    state.steps.push({ caseId: 'case-1', job: 'case-override', status: 'DONE', input: {}, output: { from: 'API_CLAIM_SUSPENDED' }, createdAt: new Date('2026-12-29T03:00:00Z') });
    state.requests.push({ ...request('step-1', missingDocs(['No Medical Report(s)'])), createdAt: new Date('2026-12-29T02:00:00Z') });
    expect(await run()).toEqual({ sent: 0, skipped: 1, errors: [] });
    state.requests.push({ ...request('step-2', missingDocs(['No Medical Report(s)'])), createdAt: new Date('2026-12-29T04:00:00Z') });
    expect(await run()).toEqual({ sent: 1, skipped: 0, errors: [] });
  });

  // Dev demo 2026-12-14: with one address for the customer and the team, the release replied to the team email and
  // Freshdesk opened a second ticket. The team email is known by its subject prefix, so the request joins the draft.
  it('the release replies on the case ticket, also when the customer and the team share one address', async () => {
    const customer = config.apiEmail.customerEmail;
    config.apiEmail.customerEmail = 'ops@test';
    try {
      state.threads.push({ id: 'thread-1', caseId: 'case-1' });
      state.messages.push({ threadId: 'thread-1', direction: 'outbound', toAddr: 'ops@test', subject: 'AYA SOMPO - API x', messageId: 'fd-ticket:7', referencesHeader: null });
      state.requests.push(held('step-1'));
      await run();
      state.requests.push({ ...request('step-2', missingDocs(['No Medical Report(s)'])), job: 'case-review' });
      await run();
      const [submission, reply] = sendReply.mock.calls.find(([, r]) => !r.subject.startsWith('(ULINK AI)'));
      expect(reply.to).toBe('ops@test');
      expect(submission.references).toContain('fd-ticket:7'); // the draft on the ticket, not the team note
    } finally {
      config.apiEmail.customerEmail = customer;
    }
  });

  it('a draft that Freshdesk refuses never stops the team notice', async () => {
    withTicket();
    saveDraft.mockRejectedValueOnce(new Error('Freshdesk is down'));
    state.requests.push(held('step-1'));
    expect(await run()).toEqual({ sent: 1, skipped: 0, errors: [] });
    expect(sendReply.mock.calls.map(([, reply]) => reply.to)).toEqual(['ops@test']);
    expect(state.events.find((e) => e.newStatus === 'API_DRAFT_NOT_SAVED').message).toMatch(/Freshdesk is down/);
  });
});

describe('the settlement report on Freshdesk (owner, 2026-12-21)', () => {
  const config = require('../config');
  const csr = () => ({ ...request('step-1', { taskType: 'CSR_REPORT', audience: 'customer', payload: { csrFilePath: '/csr/CSR-1.pdf', claimNo: '2604050015' }, dedupeKey: 'CSR-1.pdf' }), job: 'api-claim-stp' });
  beforeEach(() => { config.channel.driver = 'freshdesk'; });
  afterAll(() => { config.channel.driver = 'imap'; });

  it('is a reply on the case ticket when it has one', async () => {
    state.threads.push({ id: 'thread-1', caseId: 'case-1' });
    state.messages.push({ threadId: 'thread-1', direction: 'outbound', toAddr: 'customer@test', subject: 'AYA SOMPO - API x', messageId: 'fd-ticket:7', referencesHeader: null });
    state.requests.push(csr());
    await run();
    const [submission, reply, sender] = sendReply.mock.calls[0];
    expect([submission.messageId, reply.to, reply.internal, sender]).toEqual(['fd-ticket:7', 'customer@test', undefined, 'channel']);
    expect(reply.attachments).toEqual([expect.objectContaining({ path: '/csr/CSR-1.pdf' })]);
    expect(state.messages.at(-1).fromAddr).toBe('claims@test');
  });

  it('goes by SMTP and opens no ticket when the case has none', async () => {
    state.requests.push(csr());
    await run();
    expect(sendReply.mock.calls.map((c) => c[2])).toEqual(['smtp']);
    expect(state.messages.at(-1).fromAddr).toBe('mailbox@test'); // the real SMTP sender, not the Freshdesk address
  });
});

describe("the member's own address (setting apiMemberOwnEmail)", () => {
  const { getSettings } = require('../modules/settings/settings');
  const recognized = (claimant) => ({ caseId: 'case-1', job: 'api-claim-recognition', status: 'DONE', createdAt: '2026-12-16T01:00:00Z', output: { extractedFields: { claimant } } });
  const verified = (EMAIL) => ({ caseId: 'case-1', job: 'api-member-verification', status: 'DONE', createdAt: '2026-12-16T01:01:00Z', output: { iasMemberInfoResponse: { payload: { member: { EMAIL } } } } });
  const sentTo = () => sendReply.mock.calls.map(([, reply]) => reply.to);

  beforeEach(() => getSettings.mockResolvedValue({ apiMemberOwnEmail: true, emailTeamForApiCases: true }));
  afterAll(() => getSettings.mockResolvedValue({ apiMemberOwnEmail: false, emailTeamForApiCases: true }));

  it('uses the claim form address first', async () => {
    state.caseSteps.push(recognized({ email_address: ' zin@ri.org ' }), verified('zin.ias@ri.org'));
    state.requests.push(request('step-1', missingDocs(['No Medical Report(s)'])));
    await run();
    expect(sentTo()).toEqual(['zin@ri.org']);
  });

  it('uses IAS when the form address is missing or not an email address', async () => {
    state.caseSteps.push(recognized({ email_address: 'zin at ri dot org' }), verified('zin.ias@ri.org'));
    state.requests.push(request('step-1', missingDocs(['No Medical Report(s)'])));
    await run();
    expect(sentTo()).toEqual(['zin.ias@ri.org']);
  });

  it('with no address at all, sends to the default address and logs it on the case', async () => {
    state.caseSteps.push(recognized({}), verified(null));
    state.requests.push(request('step-1', missingDocs(['No Medical Report(s)'])));
    await run();
    expect(sentTo()).toEqual(['customer@test']);
    expect(state.events.map((e) => e.newStatus)).toContain('API_MEMBER_EMAIL_DEFAULT');
  });

  it('a case keeps a member address once used, so a later correction never moves it to a second ticket', async () => {
    state.caseSteps.push(recognized({ email_address: 'zin@ri.org' }));
    state.requests.push(request('step-1', missingDocs(['No Medical Report(s)'])));
    await run();
    state.caseSteps.push({ ...recognized({ email_address: 'zin.new@ri.org' }), createdAt: '2026-12-16T02:00:00Z' });
    state.requests.push({ ...request('step-2', { ...missingDocs(['No Medical Report(s)']), dedupeKey: 'reply:msg-1' }), job: 'case-review' });
    await run();
    expect(sentTo()).toEqual(['zin@ri.org', 'zin@ri.org']);
  });

  it('an email to the default address before the form was read does not keep the case off the member address', async () => {
    state.requests.push({ ...request('step-1', { taskType: 'MISSING_DOCUMENTS', audience: 'customer', payload: { issues: [] }, dedupeKey: 'no-documents' }), job: 'api-material-download' });
    await run();
    state.caseSteps.push(recognized({ email_address: 'zin@ri.org' }));
    state.requests.push(request('step-2', missingDocs(['No Medical Report(s)'])));
    await run();
    expect(sentTo()).toEqual(['customer@test', 'zin@ri.org']);
  });
});

it('fills the subject from the claim form, then IAS member information, and leaves a missing value empty', () => {
  const caseRecord = { tpaCaseNumber: 'AYA-CL-26043392', claimNo: '2610080016' };
  const view = {
    extractedFields: { policy: { company_name: 'IRRAWADDY GREEN TOWERS LIMITED', policy_no: '' }, claimant: { claimant_name: 'Min Thuta Kyaw' } },
    iasMemberInfoResponse: { payload: { policyholder: { POHO_NAME_1: 'KILOCAL LIMITED' }, policies: [{ POCY_REF_NO: 'AYA/YGN/AYH/25000570' }] } },
  };
  expect(subjectFor({}, caseRecord, view))
    .toBe('AYA SOMPO - API Reimbursement Claim Submission [IRRAWADDY GREEN TOWERS LIMITED] [AYA/YGN/AYH/25000570] [Min Thuta Kyaw] (Ref: AYA-CL-26043392)');
  expect(subjectFor({ subject: '(ULINK AI) Team note' }, caseRecord, view)).toBe('(ULINK AI) Team note (Ref: AYA-CL-26043392)');
});
