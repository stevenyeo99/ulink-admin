// The SMTP sender must be the login mailbox: with SMTP_FROM on the Freshdesk support address, Microsoft 365 refused the
// email (550 5.7.509, DMARC reject, UAT 2026-12-22).

const mockSendMail = jest.fn(async () => ({ messageId: '<m1@test>' }));
jest.mock('nodemailer', () => ({ createTransport: () => ({ sendMail: mockSendMail }) }));
jest.mock('../modules/email-intake/imapClient', () => ({ processUnseenMessages: jest.fn() }));
jest.mock('../config', () => ({
  smtp: { host: 'mail.test', user: 'mailbox@test', password: 'x', fromAddr: 'support@test.freshdesk.com' },
}));

const { sendReply } = require('../channels/imapSmtpChannel');

it('sends from the login mailbox, and replies go to SMTP_FROM', async () => {
  await sendReply({ messageId: null, references: null }, { to: 'ops@test', subject: 's', bodyText: 'b' });
  expect(mockSendMail).toHaveBeenCalledWith(expect.objectContaining({
    from: 'mailbox@test', replyTo: 'support@test.freshdesk.com', to: 'ops@test',
  }));
});
