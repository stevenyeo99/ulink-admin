// API_MEMBER_REPLY_PLAN.md Phase 2: while email cases are off, the API pipeline reads the mailbox for replies to API
// cases only. Anything else (a new claim email, a reply to an email case) is left for the email pipeline: nothing
// stored, no case, and on IMAP the message stays unseen. Models, storage and the thread matcher are in-memory.

jest.mock('../db/models', () => {
  const rows = { messages: [], events: [] };
  return {
    rows,
    sequelize: { transaction: (fn) => fn('tx') },
    Case: { findByPk: jest.fn(), update: jest.fn() },
    EmailThread: {},
    EmailMessage: { findOne: jest.fn(async () => null), create: jest.fn(async (row) => { rows.messages.push(row); return { id: 'msg-1', ...row }; }) },
    EmailAttachment: { create: jest.fn() },
    CaseEvent: { create: jest.fn(async (row) => rows.events.push(row)) },
  };
});
jest.mock('../storage', () => ({ getStorageAdapter: () => ({ put: jest.fn(async (key) => ({ storageRef: key })) }) }));
jest.mock('../modules/email-intake/threadMatcher', () => ({ matchOrCreateThread: jest.fn() }));
jest.mock('../modules/settings/settings', () => ({ getSettings: jest.fn() }));
jest.mock('../modules/document-checking/service', () => ({ queueDocumentsIncompleteEmail: jest.fn(), missingDocumentItems: (result) => [...result.issues, ...(result.lines || [])] }));
jest.mock('../channels', () => ({ getChannelAdapter: jest.fn() }));
jest.mock('../modules/reply-reading/service', () => ({ readReplies: jest.fn() }));

const { rows, Case } = require('../db/models');
const { readReplies } = require('../modules/reply-reading/service');
const { matchOrCreateThread } = require('../modules/email-intake/threadMatcher');
const { getSettings } = require('../modules/settings/settings');
const emailIntake = require('../modules/email-intake/service');
const { persistSubmission } = emailIntake;

const submission = { source: 'freshdesk', externalId: 'conv:9', direction: 'inbound', references: 'fd-ticket:4', subject: 'Re: claim', attachments: [] };

beforeEach(() => {
  jest.clearAllMocks();
  Object.values(rows).forEach((r) => { r.length = 0; });
});

it('stores a reply that joins an API case, and never asks the matcher to make a case', async () => {
  matchOrCreateThread.mockResolvedValue({ threadId: 'thread-1', caseId: 'api-case', isNewCase: false });
  Case.findByPk.mockResolvedValue({ source: 'API', currentStatus: 'API_CLAIM_SUSPENDED' });

  expect(await persistSubmission(submission, { repliesOnly: true })).toMatchObject({ caseId: 'api-case' });
  expect(matchOrCreateThread.mock.calls[0][2]).toEqual({ create: false });
  expect(rows.messages).toHaveLength(1);
});

it('leaves a new claim email and a reply to an email case for the email pipeline', async () => {
  matchOrCreateThread.mockResolvedValueOnce(null);
  expect(await persistSubmission(submission, { repliesOnly: true })).toEqual({ skipped: 'not a reply to an API case', leaveUnseen: true });

  matchOrCreateThread.mockResolvedValueOnce({ threadId: 'thread-2', caseId: 'email-case', isNewCase: false });
  Case.findByPk.mockResolvedValueOnce({ source: 'EMAIL' });
  expect(await persistSubmission(submission, { repliesOnly: true })).toEqual({ skipped: 'not a reply to an API case', leaveUnseen: true });

  expect(rows.messages).toHaveLength(0);
  expect(rows.events).toHaveLength(0);
});

it('the email pipeline itself still makes new cases (no change there)', async () => {
  matchOrCreateThread.mockResolvedValue({ threadId: 'thread-3', caseId: 'new-case', isNewCase: true });
  Case.findByPk.mockResolvedValue({ source: 'EMAIL', currentStatus: 'EMAIL_RECEIVED' });
  await persistSubmission(submission);
  expect(matchOrCreateThread.mock.calls[0][2]).toEqual({ create: true });
  expect(rows.messages).toHaveLength(1);
});

it('the API pipeline step reads the mailbox only while email cases are off', async () => {
  const step = require('../modules/pipeline/service').API_STEPS.find(([name]) => name === 'api-mailbox-replies')[1];
  jest.spyOn(emailIntake, 'notConfiguredReason').mockResolvedValue(null);
  getSettings.mockResolvedValue({ emailCasesEnabled: false });
  expect(await step.notConfiguredReason()).toBeNull();
  getSettings.mockResolvedValue({ emailCasesEnabled: true });
  expect(await step.notConfiguredReason()).toMatch(/email cases on/);
});

// Every further-documents request waits for a person (owner, 2026-12-14, FRESHDESK_NOTES_PLAN.md Phase 2): a reply
// with no documents does not email the customer the reminder. The case waits at DOCUMENTS_REVIEW and the team is told.
it('a reply with no documents to an incomplete email case holds the reminder for a person', async () => {
  const { queueDocumentsIncompleteEmail } = require('../modules/document-checking/service');
  matchOrCreateThread.mockResolvedValue({ threadId: 'thread-4', caseId: 'email-case', isNewCase: false });
  const result = { passed: false, issues: ['No Medical Report(s)'] };
  Case.findByPk.mockResolvedValue({ id: 'email-case', source: 'EMAIL', currentStatus: 'INCOMPLETE', documentCheckResult: result });

  await persistSubmission(submission);
  expect(Case.update).toHaveBeenCalledWith({ currentStatus: 'DOCUMENTS_REVIEW' }, { where: { id: 'email-case' }, transaction: 'tx' });
  expect(rows.events.find((e) => e.reasonCode === 'REMINDER_HELD')).toMatchObject({ prevStatus: 'INCOMPLETE', newStatus: 'DOCUMENTS_REVIEW' });
  expect(queueDocumentsIncompleteEmail).toHaveBeenCalledWith('tx', expect.objectContaining({ id: 'email-case' }), result,
    expect.objectContaining({ status: 'DOCUMENTS_REVIEW', dedupeKey: 'held|reply:msg-1' }));

  // Only a reviewer's own line was asked for: a text answer still reaches a person.
  Case.update.mockClear();
  Case.findByPk.mockResolvedValue({ id: 'email-case', source: 'EMAIL', currentStatus: 'INCOMPLETE', documentCheckResult: { passed: true, issues: [], lines: ['Treatment date?'] } });
  await persistSubmission(submission);
  expect(Case.update).toHaveBeenCalledWith({ currentStatus: 'DOCUMENTS_REVIEW' }, expect.anything());
});

// Phase 5 (owner, 2026-12-29): the AI compares a reply with what the customer was asked for. Only after every email of the
// run is stored, so a slow AI call holds up none of them.
it('the replies go to the AI after the mailbox loop; a new claim and the team\'s own email do not', async () => {
  jest.spyOn(require('../channels/freshdeskClient'), 'isConfigured').mockReturnValue(true);
  getSettings.mockResolvedValue({ mailboxEnabled: true });
  Case.findByPk.mockResolvedValue({ source: 'API', currentStatus: 'API_CLAIM_SUSPENDED' });
  const arrives = async (message, isNewCase = false) => {
    matchOrCreateThread.mockResolvedValue({ threadId: 'thread-5', caseId: 'case-5', isNewCase });
    const stored = await persistSubmission(message);
    expect(readReplies).not.toHaveBeenCalled();
    return { ok: true, ...stored };
  };
  jest.spyOn(require('../channels'), 'getChannelAdapter').mockReturnValue({
    fetchNewSubmissions: async () => [await arrives(submission), await arrives(submission, true), await arrives({ ...submission, direction: 'outbound' })],
  });
  jest.spyOn(emailIntake, 'notConfiguredReason').mockResolvedValue(null);
  await emailIntake.run();
  expect(readReplies).toHaveBeenCalledTimes(1);
  expect(readReplies).toHaveBeenCalledWith(['msg-1'], expect.any(Number));
});
