// A claim with two visits (UAT AYA-CL-26041363): doctor's notes on 24 and 26 Sep, a consultation voucher on each. The
// medical record is the 24 Sep note; the 26 Sep voucher matches the 26 Sep note, so it is not a date mismatch. An old
// visit's note (more than 30 days from the medical record) does not clear an old voucher.

jest.mock('../db/models', () => ({ Setting: { findAll: jest.fn(async () => []) } }));

const { getSettings } = require('../modules/settings/settings');
const { evaluateDocumentChecks, fieldsReadCheck, forCasePage } = require('../modules/document-checking/checklist');

const note = (page, date, confidence = 0.9) => ({ page: `VSQAK14067.pdf - page ${page}`, kind: 'consultation_note', date, confidence });
const fields = (secondDate, notes) => ({
  claim: { appointment_date: '2026-09-24', total_claim_amount: 64000 },
  medical: { detail_of_illness_injury: 'Fever', hospital_or_clinic_name: 'Aung Thit Sar Hospital' },
  medical_record: { present: true, legible: true, date: '2026-09-24' },
  invoices: { present: true, items: [
    { subtotal: 32000, date: '2026-09-24', voucher_type: 'consultation', legible: true, has_clinic_stamp_or_doctor_signature: true },
    { subtotal: 32000, date: secondDate, voucher_type: 'consultation', legible: true, has_clinic_stamp_or_doctor_signature: true },
  ] },
  bank: { bank_name: 'KBZ', bank_account_name: 'a', bank_account_number: '1' },
  document_list: notes,
});
const dateLine = (f) => evaluateDocumentChecks(f).checklist.find((i) => i.code === 'INVOICE_DATE_INCONSISTENT');

beforeEach(async () => { await getSettings(); });

it("a voucher dated on another doctor's note passes, naming that note's pages", () => {
  const line = dateLine(fields('2026-09-26', [note(4, '2026-09-24'), note(6, '2026-09-26'), note(17, '2026-09-26')]));
  expect(line).toMatchObject({ passed: true, confidence: 1, note: "Voucher 2 date (2026-09-26) matches the doctor's note on page 6, 17." });
});

it('a voucher with no doctor\'s note on its date still fails, listing the notes found', () => {
  const line = dateLine(fields('2026-09-28', [note(4, '2026-09-24'), note(6, '2026-09-26')]));
  expect(line.passed).toBe(false);
  expect(line.note).toBe("Voucher 2 date (2026-09-28) differs from Medical record date (2026-09-24) by 4 day(s). Doctor's notes found: 2026-09-24 (page 4), 2026-09-26 (page 6).");
});

it("an old visit's note, or a note the AI was unsure of, does not clear the voucher", () => {
  expect(dateLine(fields('2024-07-19', [note(4, '2026-09-24'), note(8, '2024-07-19')])).passed).toBe(false);
  expect(dateLine(fields('2026-09-26', [note(4, '2026-09-24'), note(6, '2026-09-26', 0.5)])).passed).toBe(false);
});

// The AI took the 26 Sep note as the medical record; the claim form says 24 Sep.
describe('the claim date on another doctor\'s note', () => {
  const second = (notes) => ({ ...fields('2026-09-26', notes), medical_record: { present: true, legible: true, date: '2026-09-26' } });
  const claimLine = (f) => evaluateDocumentChecks(f).checklist.find((i) => i.code === 'TREATMENT_DATE_INCONSISTENT');

  it('passes, names both visits and links the note', () => {
    const f = second([note(4, '2026-09-24'), note(6, '2026-09-26')]);
    const result = evaluateDocumentChecks(f);
    expect(claimLine(f)).toMatchObject({
      passed: true, confidence: 1,
      note: "Claim date (2026-09-24) matches the doctor's note on page 4. Doctor's notes found: 2026-09-24 (page 4), 2026-09-26 (page 6).",
    });
    const line = forCasePage(result, f).checklist.find((i) => i.code === 'TREATMENT_DATE_INCONSISTENT');
    expect(line.pages).toContainEqual({ what: "Doctor's note", page: 'VSQAK14067.pdf - page 4' });
  });

  it('names a page number once when both claim PDFs hold the same note', () => {
    const twice = (n) => ({ ...n, page: n.page.replace('VSQAK14067', 'E-Claim') });
    const notes = [note(4, '2026-09-24'), note(6, '2026-09-26')];
    expect(claimLine(second([...notes, ...notes.map(twice)])).note)
      .toBe("Claim date (2026-09-24) matches the doctor's note on page 4. Doctor's notes found: 2026-09-24 (page 4), 2026-09-26 (page 6).");
  });

  it('fails without a sure note on that date, listing the notes found', () => {
    expect(claimLine(second([note(4, '2026-09-24', 0.5), note(6, '2026-09-26')])).passed).toBe(false);
    const line = claimLine(second([note(6, '2026-09-26')]));
    expect(line.passed).toBe(false);
    expect(line.note).toBe("Claim date (2026-09-24) differs from Medical record date (2026-09-26) by 2 day(s). Doctor's notes found: 2026-09-26 (page 6).");
  });

  it('fails when no voucher is dated on the claim date', () => {
    const f = second([note(4, '2026-09-24'), note(6, '2026-09-26')]);
    f.invoices.items.shift();
    expect(claimLine(f).passed).toBe(false);
  });

  it('a note without a score, or with a date that is not a real one, does not count', () => {
    expect(claimLine(second([note(4, '2026-09-24', null), note(6, '2026-09-26')])).passed).toBe(false);
    const f = second([note(4, '25/07/2024'), note(6, '2026-09-26')]);
    f.claim.appointment_date = '25/07/2024';
    f.invoices.items[0].date = '25/07/2024';
    expect(claimLine(f).note ?? '').not.toContain('25/07/2024 (page 4)');
    expect(claimLine(f).passed).toBe(false);
  });

  it('a note more than 30 days from the medical record does not count', () => {
    const f = second([note(4, '2026-07-01'), note(6, '2026-09-26')]);
    f.claim.appointment_date = '2026-07-01';
    f.invoices.items[0].date = '2026-07-01';
    expect(claimLine(f).passed).toBe(false);
  });

  it('a photo doubt on the medical record date stays open on the key values', () => {
    const f = second([note(4, '2026-09-24'), note(6, '2026-09-26')]);
    f.field_evidence = [{ field: 'medical_record.date', confidence: 0, reason: 'r', photo: 'The photo reads "28.9.26"', page: 'VSQAK14067.pdf - page 6' }];
    expect(fieldsReadCheck(f, evaluateDocumentChecks(f).checklist)).toMatchObject({ confidence: 0 });
  });
});
