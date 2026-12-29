// reply-reading (Freshdesk feedback 28/12, Phase 5): the AI's reading of a customer's reply is a suggestion, and these
// rules are the code's, not the AI's: the quote is in the reply, a document or a bank detail is never settled by text,
// an unsure answer is unclear, and a failure leaves the case as it was. The AI is mocked.
jest.mock('../modules/claim-recognition/llmClient', () => ({ synthesizeJson: jest.fn() }));
jest.mock('../modules/case-requests/emailDraft', () => ({ emailDraft: jest.fn() }));
jest.mock('../modules/settings/settings', () => ({ lastReadSettings: () => ({ aiConfidenceThreshold: 0.7 }), getSettings: jest.fn() }));
jest.mock('../db/models', () => ({
  Case: { findByPk: jest.fn() }, EmailMessage: { findByPk: jest.fn(), update: jest.fn() }, EmailThread: {}, EmailAttachment: {},
  EmailTask: { findAll: jest.fn(async () => []) }, ApiCaseStep: { findAll: jest.fn(async () => []) },
}));

const { Case, EmailMessage, EmailTask, ApiCaseStep } = require('../db/models');
const { synthesizeJson } = require('../modules/claim-recognition/llmClient');
const { emailDraft } = require('../modules/case-requests/emailDraft');
const { ISSUES, issueForFlag } = require('../modules/document-checking/checklist');
const { matchReply, readReplies, ownWords } = require('../modules/reply-reading/service');

const REPLY = 'Hello,\nThe eye test was on\n8 October 2026.';
const says = (over = {}) => ({ n: 1, asksForDocument: false, result: 'answered', answer: 'The eye test was on 8 October 2026', quote: 'The eye test was on 8 October 2026.', confidence: 0.95, reason: 'It gives the date.', ...over });
const read = async (item, entry, from = 'reviewer', reply = REPLY) => {
  synthesizeJson.mockResolvedValueOnce({ items: entry ? [entry] : [], sendsLater: false, question: null });
  return (await matchReply([{ text: item, from }], reply)).items[0];
};
const QUESTION = 'Please confirm the date of your eye test';

beforeEach(() => jest.clearAllMocks());

it('a staff question answered by text, with the words of the reply', async () => {
  expect(await read(QUESTION, says())).toMatchObject({ item: QUESTION, from: 'reviewer', result: 'answered', answer: 'The eye test was on 8 October 2026' });
});

it.each([
  ['words that are not in the reply', says({ quote: 'on 9 October 2026' })],
  ['no words from the reply', says({ quote: null })],
  ['no answer', says({ answer: ' ' })],
  ['an unsure answer', says({ confidence: 0.7 })],
  ['no entry for the item', null],
  ['the words of the question itself', says({ quote: 'the date of your eye test' }), `Thank you. ${QUESTION}`],
  ['an unknown result', says({ result: 'closed' })],
])('unclear: %s', async (_, ...[entry, reply]) => {
  expect(await read(QUESTION, entry, 'reviewer', reply)).toMatchObject({ result: 'unclear', answer: null });
});

it.each([
  ['a missing document', ISSUES.NO_MEDICAL_REPORT, 'system'],
  ['a date missing on a document', ISSUES.EYE_TEST_SLIP_UNDATED, 'system'],
  ['a missing form value', 'Please provide the missing email address.', 'system'],
  ['the delegation letter payee', issueForFlag({ code: 'DELEGATION_PAYEE_INCONSISTENT' }), 'system'],
  ['bank details', ISSUES.MISSING_BANK_INFO, 'system'],
  ['a staff question about the bank account', 'Please confirm your bank account number', 'reviewer'],
  ['a staff question about who is paid', 'Who should receive the payment?', 'reviewer'],
  ['a staff line that asks for a document', 'Please send the dated eye test record', 'reviewer', { asksForDocument: true }],
  ['a staff question in other words', 'Who should we pay?', 'reviewer'],
  ['a staff question with "paid"', 'Who should be paid?', 'reviewer'],
  ['a staff question with "transfer"', 'Where should we transfer it?', 'reviewer'],
  ...['Send it to KBZPay 09123', 'Please transfer to Daw Mya 09123', 'Send it to AYA Pay 09123', 'Refund to my wife', 'Send the money to Daw Mya', 'ငွေလွှဲပေးပါ']
    .map((answer) => [`payment details given as another answer: ${answer}`, QUESTION, 'reviewer', { answer }]),
])('text never settles %s', async (_, ...[item, from, over]) => {
  expect(await read(item, says(over), from)).toMatchObject({ result: 'still_needed', answer: null });
});

it.each([
  ['a hospital transfer', 'Why was the patient transferred to another hospital?', {}],
  ['"on account of"', QUESTION, { answer: 'Late on account of rain' }],
  ['a Burmese name with the word for silver', 'Who was the doctor?', { answer: 'ဦးငွေစိုး' }],
])('not a payment detail: %s', async (_, ...[item, over]) => {
  expect(await read(item, says(over))).toMatchObject({ result: 'answered' });
});

it('a short answer, or one that repeats words of the question, is the customer\'s own', async () => {
  expect(await read('Was the diagnosis confirmed by a doctor?', says({ answer: 'No', quote: 'No' }), 'reviewer', 'No')).toMatchObject({ result: 'answered' });
  expect(await read('Was your eye test on 8 October 2026?', says({ quote: '8 October 2026' }), 'reviewer', 'Yes, 8 October 2026')).toMatchObject({ result: 'answered' });
});

it('an answer that has the words of a short staff line in it', async () => {
  expect(await read('Treatment date', says({ quote: 'The treatment date is 8 October 2026' }), 'reviewer', 'The treatment date is 8 October 2026')).toMatchObject({ result: 'answered' });
});

it('an explanation can settle a check that compares documents', async () => {
  expect(await read(issueForFlag({ code: 'HOSPITAL_NAME_INCONSISTENT' }), says(), 'system')).toMatchObject({ result: 'answered', code: 'HOSPITAL_NAME_INCONSISTENT' });
});

it('finds the quoted words also with zero-width characters between Burmese words', async () => {
  const quote = 'အောက်တိုဘာလ ၈ ရက်နေ့တွင်';
  expect(await read(QUESTION, says({ quote }), 'reviewer', 'အောက်တိုဘာလ\u200b ၈ ရက်\u200bနေ့တွင်')).toMatchObject({ result: 'answered' });
});

it.each([
  ['>', 'Thank you\r\n> Please confirm the date'],
  ['Outlook', 'Thank you\r\n\r\nFrom: Claims <claims@test>\r\nSent: Tuesday\r\nPlease confirm the date'],
  ['Original Message', 'Thank you\n-----Original Message-----\nPlease confirm the date'],
  ['Gmail', 'Thank you\n\nOn Tue, 29 Dec 2026 at 10:00, Claims <claims@test> wrote:\nPlease confirm the date'],
])('leaves out the earlier email under the reply: %s', (_, body) => {
  expect(ownWords(body)).toBe('Thank you');
});

it('keeps answers written between or under marked lines', () => {
  expect(ownWords('See below.\n\nOn Tue, 29 Dec 2026 at 10:00,\nClaims <claims@test> wrote:\n> date?\n8 October\n> clinic?\nSunny')).toBe('See below.\n\n8 October\nSunny');
});

it('keeps the customer\'s last line when it starts with "On"', () => {
  expect(ownWords('On 5 May I was treated.\n\nOn Mon, 1 Jun 2026, Claims <claims@test> wrote:\n> date?')).toBe('On 5 May I was treated.');
  expect(ownWords('On 5 May I was treated.\nOn Mon, 1 Jun 2026, Claims <claims@test> wrote:\n> date?')).toBe('On 5 May I was treated.');
});

it('leaves out an unmarked earlier email that has an older marked one under it', () => {
  expect(ownWords('Thank you\n\nFrom: Claims <claims@test>\nSent: Tuesday\nPlease confirm the date\n> older')).toBe('Thank you');
});

it('is quick on a very long line', () => {
  const started = Date.now();
  ownWords(`On ${'a@b.c '.repeat(50_000)}`);
  expect(Date.now() - started).toBeLessThan(1000);
});

it('keeps a customer sentence that starts like one', () => {
  expect(ownWords('On 8 October the doctor wrote:\nrest')).toBe('On 8 October the doctor wrote:\nrest');
});

describe('readReplies', () => {
  const at = (h) => new Date(`2026-12-29T0${h}:00:00Z`);
  const message = { id: 'msg-1', bodyText: REPLY, receivedAt: at(5), EmailThread: { caseId: 'case-1' }, EmailAttachments: [{}] };
  const sent = (issues, h, over = {}) => ({ createdAt: at(h), input: { email: { taskType: 'MISSING_DOCUMENTS', payload: { issues } } }, output: { messageId: 'fd:1' }, ...over });
  beforeEach(() => {
    Case.findByPk.mockResolvedValue({ id: 'case-1', source: 'API' });
    EmailMessage.findByPk.mockResolvedValue(message);
    ApiCaseStep.findAll.mockResolvedValue([]);
    emailDraft.mockResolvedValue({ system: [ISSUES.NO_MEDICAL_REPORT], reviewer: [QUESTION, 'Added after the email'] });
    synthesizeJson.mockResolvedValue({ items: [says({ result: 'not_answered', answer: null, quote: null }), says({ n: 2 })], sendsLater: true, question: null });
  });

  it('compares the reply with the items sent before it that are still open, and stores the reading on the reply', async () => {
    // Newest first: one sent after the reply, a skipped one, then the one the customer answers.
    ApiCaseStep.findAll.mockResolvedValue([sent(['Later'], 6), sent(['Skipped'], 4, { output: { skipped: 'x' } }), sent([ISSUES.NO_MEDICAL_REPORT, 'Closed since', QUESTION], 3)]);
    await readReplies(['msg-1']);
    expect(JSON.parse(synthesizeJson.mock.calls[0][0].userText)).toEqual({ items: [{ n: 1, text: ISSUES.NO_MEDICAL_REPORT }, { n: 2, text: QUESTION }], reply: REPLY, hasFiles: true });
    const [{ replyReading }, where] = EmailMessage.update.mock.calls[0];
    expect(where).toEqual({ where: { id: 'msg-1' } });
    expect(replyReading.items.map((i) => i.result)).toEqual(['not_answered', 'answered']);
    expect(replyReading.sendsLater).toBe(true);
  });

  it('email case: the request is its sent email task', async () => {
    Case.findByPk.mockResolvedValue({ id: 'case-1', source: 'EMAIL' });
    EmailTask.findAll.mockResolvedValueOnce([{ sentAt: at(3), payload: { issues: [QUESTION] } }]);
    await readReplies(['msg-1']);
    expect(JSON.parse(synthesizeJson.mock.calls[0][0].userText).items).toEqual([{ n: 1, text: QUESTION }]);
  });

  it('nothing asked yet, nothing open any more, or no text: the AI is not called', async () => {
    await readReplies(['msg-1']);
    ApiCaseStep.findAll.mockResolvedValue([sent([QUESTION], 3)]);
    emailDraft.mockResolvedValue({ system: [], reviewer: [] });
    await readReplies(['msg-1']);
    EmailMessage.findByPk.mockResolvedValue({ ...message, bodyText: ' \r\n' });
    await readReplies(['msg-1']);
    expect(synthesizeJson).not.toHaveBeenCalled();
  });

  it('the AI failed on one reply: the next one is still read', async () => {
    ApiCaseStep.findAll.mockResolvedValue([sent([QUESTION], 3)]);
    synthesizeJson.mockRejectedValueOnce(new Error('failed'));
    await readReplies(['msg-1', 'msg-2']);
    expect(EmailMessage.update.mock.calls.map(([, q]) => q.where.id)).toEqual(['msg-2']);
  });

  it('a reply to a team notice is not the customer', async () => {
    ApiCaseStep.findAll.mockResolvedValue([sent([QUESTION], 3)]);
    EmailMessage.findByPk.mockResolvedValue({ ...message, subject: 'Re: (ULINK AI) Information requested from the customer' });
    await readReplies(['msg-1']);
    expect(synthesizeJson).not.toHaveBeenCalled();
  });

  it('the AI hangs: stops after two minutes', async () => {
    jest.useFakeTimers();
    ApiCaseStep.findAll.mockResolvedValue([sent([QUESTION], 3)]);
    synthesizeJson.mockReturnValueOnce(new Promise(() => {}));
    const done = readReplies(['msg-1', 'msg-2']);
    await jest.advanceTimersByTimeAsync(120_000);
    await done;
    jest.useRealTimers();
    expect(synthesizeJson).toHaveBeenCalledTimes(1);
  });
});
