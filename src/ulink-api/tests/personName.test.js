// Myanmar titles in the name checks (owner 2026-12-23, STP-PROD_Fix item 11). No AI call: the AI client is mocked.
jest.mock('../modules/claim-recognition/llmClient', () => ({ synthesizeJson: jest.fn() }));

const { synthesizeJson } = require('../modules/claim-recognition/llmClient');
const { comparePersonNames } = require('../modules/shared/personName');
const { personMatch } = require('../modules/document-checking/identityJudgment');
const { evaluate } = require('../modules/member-verification/checks');

beforeEach(() => synthesizeJson.mockReset());

const CASES = [
  // the same name apart from the title, capitals, spaces and dots
  ['U Aung Min', 'Aung Min', 'same'],
  ['Ko Aung Min', 'U AUNG MIN', 'same'],
  ['Daw Hla Hla', 'Ma Hla Hla', 'same'],
  ['Mg. Aung Min', 'Maung Aung Min', 'same'],
  ['Phyokochit', 'Ko Phyo Ko Chit', 'same'], // AYA-CL-26054532
  ['Hla Hla', 'HlaHla', 'same'],
  ['ဦးအောင်မင်း', 'အောင်မင်း', 'same'],
  ['မောင်အောင်မင်း', 'ကို အောင်မင်း', 'same'],
  ['မနီလာ', 'ဒေါ်နီလာ', 'same'],
  // a title word that is part of the name
  ['Ko Ko Aung', 'Ko Aung', 'same'],
  ['Ma Ma Lay', 'Daw Ma Lay', 'same'],
  ['Ko Ko', 'Ma Ma', null],
  ['Maung Maung', 'U Maung', null],
  // a male and a female title
  ['U Aung Min', 'Daw Aung Min', 'title_conflict'],
  ['Ko Lay Lay', 'Ma Lay Lay', 'title_conflict'],
  ['ဦးနီလာ', 'ဒေါ်နီလာ', 'title_conflict'],
  // not decided here: the AI's work
  ['May Htet Htet Aung', 'Htet Htet Aung', null], // May is no title (AYA-CL-26053392)
  ['Mya Mya', 'Ya Mya', null],
  ['Thiha', 'Nay Thiha Aung', null],
  ['Thida', 'Thidar', null],
  ['မြတ်သောင်း', 'ြတ်သောင်း', null], // မ here is the first letter, not the title
  ['မင်းအောင်', 'င်းအောင်', null],
  ['Daw Hla', 'ဒေါ်လှ', null],
  ['-', '-', null],
  ['U', 'U', null],
  [null, 'Aung Min', null],
  ['', '', null],
];
it.each(CASES)('%s | %s → %s', (a, b, expected) => {
  expect(comparePersonNames(a, b)).toBe(expected);
  expect(comparePersonNames(b, a)).toBe(expected);
});

it('the document check: a sure answer needs no AI call; a title conflict fails for a person', async () => {
  expect(await personMatch('Phyokochit', 'Ko Phyo Ko Chit')).toMatchObject({ consistent: true, confidence: 1 });
  expect(await personMatch('U Aung Min', 'Daw Aung Min')).toMatchObject({ consistent: false, reason: expect.stringContaining('A person must check') });
  expect(synthesizeJson).not.toHaveBeenCalled();
});

it('the document check: anything else is still judged by the AI, and a missing name stays not checked', async () => {
  synthesizeJson.mockResolvedValue({ consistent: false, confidence: 0.9, reason: 'Two people' });
  expect(await personMatch('Khin Maung', 'Kyaw Than Aung')).toEqual({ consistent: false, confidence: 0.9, reason: 'Two people' });
  expect(synthesizeJson).toHaveBeenCalledTimes(1);
  expect(await personMatch(null, 'Khin Maung')).toBeNull();
  expect(synthesizeJson).toHaveBeenCalledTimes(1);
});

it.each([
  ['Mg Aung Min', 'Aung Min', true],
  ['HlaHla', 'Daw Hla Hla', true],
  ['-', '-', true], // as before
  ['U Aung Min', 'Daw Aung Min', false],
  ['Thiha', 'Nay Thiha Aung', false],
  [null, 'Thiha', null],
])('the account holder against IAS: %s | %s → %s', (form, ias, expected) => {
  const result = evaluate({ bank: { bank_account_name: form } }, { success: true, payload: { member: { CL_PAY_ACCT_NAME: ias }, memberPlans: [{}], policies: [] } });
  expect(result.checks.hard.bankAccountNameMatch).toBe(expected);
});
