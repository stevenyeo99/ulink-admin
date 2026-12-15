// SYSTEM_4 E4-02: no mailbox to read — the IMAP driver with no IMAP_HOST, or *Read the mailbox* switched off on the
// System settings page. The pipelines skip email-intake on notConfiguredReason(), and a direct run says why instead of a
// connection error.

jest.mock('../db/models', () => ({ Setting: { findAll: jest.fn(async () => []) } }));
jest.mock('../channels', () => ({ getChannelAdapter: jest.fn(() => ({ fetchNewSubmissions: jest.fn(async () => []) })) }));

const config = require('../config');
const { Setting } = require('../db/models');
const emailIntake = require('../modules/email-intake/service');

const saved = { driver: config.channel.driver, host: config.imap.host, freshdesk: { ...config.freshdesk } };
afterEach(() => {
  config.channel.driver = saved.driver;
  config.imap.host = saved.host;
  Object.assign(config.freshdesk, saved.freshdesk);
});

it('is not configured with the Freshdesk driver and no API key', async () => {
  config.channel.driver = 'freshdesk';
  Object.assign(config.freshdesk, { domain: 'x.freshdesk.com', apiKey: '' });
  expect(await emailIntake.notConfiguredReason()).toBe('inbox not configured (FRESHDESK_DOMAIN or FRESHDESK_API_KEY is empty)');
});

it('is not configured with the IMAP driver and no IMAP_HOST, and a run says so', async () => {
  config.channel.driver = 'imap_smtp';
  config.imap.host = '';
  expect(await emailIntake.notConfiguredReason()).toBe('inbox not configured (IMAP_HOST is empty)');
  await expect(emailIntake.run()).rejects.toThrow('inbox not configured');
});

it('is configured once IMAP_HOST is set', async () => {
  config.channel.driver = 'imap_smtp';
  config.imap.host = 'imap.example.com';
  expect(await emailIntake.notConfiguredReason()).toBeNull();
  await expect(emailIntake.run()).resolves.toEqual({ processed: 0, skippedPolicyTickets: [], errors: [] });
});

it('counts the tickets the email policy list skipped apart from duplicates and replies left unseen', async () => {
  config.channel.driver = 'imap_smtp';
  config.imap.host = 'imap.example.com';
  require('../channels').getChannelAdapter.mockReturnValueOnce({
    fetchNewSubmissions: jest.fn(async () => [
      { externalId: 'ticket:1', ok: true, caseId: 7 },
      { externalId: 'ticket:2', ok: true, skipped: true }, // a duplicate
      { externalId: 'conv:3', ok: true, skipped: 'not a reply to an API case', leaveUnseen: true },
      { externalId: 'ticket:4', ok: true, policySkipped: true, ticketId: 4, subject: 'Claim', reason: 'policy X not allowed' },
    ]),
  });
  await expect(emailIntake.run({ repliesOnly: true })).resolves.toEqual({
    processed: 2,
    leftForEmailPipeline: 1,
    skippedPolicyTickets: [{ ticketId: 4, subject: 'Claim', reason: 'policy X not allowed' }],
    errors: [],
  });
});

it('reads nothing when the mailbox is switched off on the System settings page', async () => {
  config.channel.driver = 'imap_smtp';
  config.imap.host = 'imap.example.com';
  Setting.findAll.mockResolvedValue([{ key: 'mailboxEnabled', value: false }]);
  expect(await emailIntake.notConfiguredReason()).toBe('mailbox switched off (System settings)');
  await expect(emailIntake.run()).rejects.toThrow('mailbox switched off');
  Setting.findAll.mockResolvedValue([]);
});

it('does not depend on IMAP for another channel driver', async () => {
  config.channel.driver = 'freshdesk';
  config.imap.host = '';
  expect(await emailIntake.notConfiguredReason()).toBeNull();
});

// The API pipeline's reply step only takes what the mailbox brought in — off with it.
it('skips the API reply step whenever the mailbox is not read', async () => {
  const apiReplyIntake = require('../modules/api-reply-intake/service');
  config.channel.driver = 'imap_smtp';
  config.imap.host = '';
  expect(await apiReplyIntake.notConfiguredReason()).toBe('inbox not configured (IMAP_HOST is empty)');
});
