// The doctor's note text must be on the medical pages (UAT AYA-CL-26041363, 2026-12-31): it decides the ICD-10 code.
const { checkNoteText } = require('../modules/claim-recognition/noteText');

const FORM = '[a.pdf - page 2]\nDetail of illness injury: နေမကောင်း dengue\nFull Description of Treatment: အဖျားကြီး သွေးလွန်တုပ်ကွေး စမ်းသပ်စစ်ဆေး';
const NOTE = '[a.pdf - page 4]\n24.9.26\nBP - 90/60 mmHg\nfeel warm\nDiclo 40 mg\nBeneclam 150 mg\nDoctor: unclear';
const LIST = [{ page: '[a.pdf - page 2]', kind: 'claim_form' }, { page: 'a.pdf - page 4', kind: 'consultation_note' }];
const marked = (text, { note = NOTE, extra = [], record = {}, list = LIST, chunks = [FORM, note], evidence = [] } = {}) => checkNoteText({
  medical_record: { present: true, diagnosis_or_treatment: text, ...record }, document_list: list, field_evidence: evidence,
}, chunks, extra).medical_record.note_not_on_page === true;
const noteListedAs = (kind) => [LIST[0], { page: 'a.pdf - page 4', kind }];

it('a text read from the note is kept, also with a word spelled differently or a doubt mark on the page', () => {
  expect(marked('BP 90/60; feel warm; Diclo 40 mg; Benecalm 150 mg')).toBe(false);
  expect(marked('Rhinitis', { note: '[a.pdf - page 4]\nRhini[?]tis' })).toBe(false);
  expect(marked('ဖျာ', { note: '[a.pdf - page 4]\nကိုယ်ဖျားနာကိုက်ခဲ' })).toBe(false);
});

it("an invented text, or the claim form's own words, is marked", () => {
  expect(marked('c/o fever x 1 day; throat; T 96.6 F; Paracetamol syrup')).toBe(true);
  expect(marked('အဖျားကြီး သွေးလွန်တုပ်ကွေး')).toBe(true);
  expect(marked('unclear; dengue')).toBe(true);
  expect(marked('unclear')).toBe(true);
  expect(marked('DM; HT')).toBe(true);
});

it('the claim form does not count when the page list is missing or calls it "other"', () => {
  expect(marked('dengue', { list: undefined })).toBe(true);
  expect(marked('dengue', { list: [{ ...LIST[0], kind: 'other' }, LIST[1]] })).toBe(true);
});

it('the book cover is no note; a receipt is only when the medical record date was read on it', () => {
  expect(marked('feel warm', { list: noteListedAs('medical_book_cover') })).toBe(true);
  expect(marked('feel warm', { list: noteListedAs('voucher') })).toBe(true);
  expect(marked('feel warm', { list: noteListedAs('voucher'), evidence: [{ field: 'medical_record.date', page: '[a.pdf - page 4]' }] })).toBe(false);
});

it('two files of one name: the note under the same label as a receipt still counts', () => {
  const chunks = ['[image.jpg - page 1]\nTotal 5,000', '[image.jpg - page 1]\nRhinitis'];
  const list = [{ page: 'image.jpg - page 1', kind: 'voucher' }, { page: 'image.jpg - page 1', kind: 'consultation_note' }];
  expect(marked('Rhinitis', { chunks, list })).toBe(false);
});

it('the upright reading of a sideways photo counts', () => {
  expect(marked('Rhinitis')).toBe(true);
  expect(marked('Rhinitis', { extra: ['[a.pdf - page 4] The photo on this page, turned left so it reads normally:\nDiagnosis: Rhinitis'] })).toBe(false);
});

it('no record or no text: nothing to mark', () => {
  expect(marked(null)).toBe(false);
  expect(marked('fever', { record: { present: false } })).toBe(false);
});
