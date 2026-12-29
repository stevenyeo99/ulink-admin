// Human-in-the-loop switches (2026-09-29), both off by default:
// #1 stpBlockOnReviewPoints — a claim with an open review point never goes STP;
// #2 every request to the customer for documents waits for a person (owner, 2026-12-14; was the switch
//    holdUnsureMissingDocsEmail, only when the AI was unsure): send it, or override the check.

jest.mock('../db/models', () => ({
  CaseRequest: { findAll: jest.fn(async () => []), update: jest.fn(async () => [0]) }, // reviewer's own lines (SYSTEM_4 E4-28): none
  sequelize: { transaction: (fn) => fn('tx') },
  Case: { update: jest.fn().mockResolvedValue([1]), findAll: jest.fn() },
  CaseEvent: { create: jest.fn(), findAll: jest.fn().mockResolvedValue([]), findOne: jest.fn().mockResolvedValue(null) },
  EmailThread: { findAll: jest.fn(async () => [{ id: 't1' }]) },
  EmailMessage: { findOne: jest.fn(async () => null) }, // no customer reply
  Setting: { findAll: jest.fn(), upsert: jest.fn() },
  StpRule: { findAll: jest.fn() },
  StpBlockedDiagnosis: { findAll: jest.fn() },
  StpBlockedBenefit: { findAll: jest.fn() },
  ClaimRoute: { findOne: jest.fn() },
}));
jest.mock('../modules/shared/emailTaskQueue', () => ({ queueDedupedTask: jest.fn() }));

const { Case, Setting } = require('../db/models');
const { queueDedupedTask } = require('../modules/shared/emailTaskQueue');
const { evaluateStp } = require('../modules/ias-claim-preparation/stpEligibility');
const { heldDocumentPoints } = require('../modules/document-checking/holdForReview');
const { evaluateDocumentChecks } = require('../modules/document-checking/checklist');
const { setSettings } = require('../modules/settings/settings');
const documentChecking = require('../modules/document-checking/service');
const { render } = require('../modules/email-sender/templates');

beforeEach(() => { jest.clearAllMocks(); Setting.findAll.mockResolvedValue([]); });

describe('#1 open review point blocks STP', () => {
  const config = { rules: [{ caseSource: 'EMAIL', benefitType: 'OP', currency: 'MMK', stpAllowed: true, amountLimit: '50000' }], blockedDiagnoses: [] };
  const input = { source: 'EMAIL', currency: 'MMK', diagCode: 'J06.9', lines: [{ benefitType: 'OP', subtotal: 30000 }], openReviewPoints: [{ decision: 'Medical record present', reason: 'AI unsure' }] };

  it('switch off: STP as before, whatever the review points', () => {
    expect(evaluateStp(config, input).isStp).toBe(true);
  });

  it('switch on: an open review point stops STP, and says which', () => {
    expect(evaluateStp({ ...config, blockOnReviewPoints: true }, input))
      .toMatchObject({ isStp: false, reasons: ['Open review point: Medical record present (AI unsure) — a person checks first.'] });
    expect(evaluateStp({ ...config, blockOnReviewPoints: true }, { ...input, openReviewPoints: [] }).isStp).toBe(true);
  });
});

describe('#2 why a failed check waits for a person', () => {
  it('every finding of a failed check, sure or unsure; an information line is no finding', () => {
    expect(heldDocumentPoints({ passed: false, details: [{ code: 'NO_MEDICAL_REPORT' }, { code: 'MISSING_BANK_INFO' }, { code: 'INVOICE_DATE_INCONSISTENT' }], checklist: [
      { code: 'NO_MEDICAL_REPORT', label: 'Medical report present', passed: false, confidence: 0.9 },
      { code: 'MISSING_BANK_INFO', label: 'Bank information', passed: false },
      { code: 'INVOICE_DATE_INCONSISTENT', label: 'Invoice date(s) are inconsistent with medical record date', passed: false, confidence: 1 },
      { code: 'VITAMIN_OR_SUPPLEMENT', label: 'Vitamins / supplements found on the vouchers', passed: false },
      { code: 'UNCLEAR_VOUCHER', label: 'Voucher readable', passed: true },
    ] })).toEqual(['Not met: Medical report present', 'Not met: Bank information', 'Invoice date(s) are inconsistent with medical record date']);
  });

  it('a passed check holds nothing; a failed one with no failed line still holds', () => {
    expect(heldDocumentPoints({ passed: true, checklist: [{ code: 'NO_MEDICAL_REPORT', label: 'Medical report present', passed: false }] })).toEqual([]);
    expect(heldDocumentPoints({ passed: false, issues: ['No medical report'], checklist: [] })).toEqual(['Documents are missing']);
  });

  it('the vouchers net of a refund slip: 102,950 - 5,250 = 97,700, and the refund fails the check', () => {
    const base = require('./fixtures/documentChecking/real-complete-case.json').extractedFields;
    const fields = { ...base, invoices: { present: true, items: [{ subtotal: 102950 }, { subtotal: -5250 }] }, claim: { ...base.claim, total_claim_amount: 97700 } };
    const line = evaluateDocumentChecks(fields).checklist.find((l) => l.code === 'VOUCHER_AMOUNT_MISMATCH');
    expect(line).toMatchObject({ passed: false, confidence: 1 });
    expect(evaluateDocumentChecks({ ...fields, invoices: { present: true, items: [{ subtotal: 97700 }] } })
      .checklist.find((l) => l.code === 'VOUCHER_AMOUNT_MISMATCH').passed).toBe(true);
  });
});

describe('#2 email case: holding the customer email', () => {
  const result = (confidence) => ({
    passed: false,
    issues: ['No medical report'],
    details: [{ code: 'NO_MEDICAL_REPORT' }],
    checklist: [{ code: 'NO_MEDICAL_REPORT', label: 'Medical report present', passed: false, confidence }],
  });
  const caseRecord = { id: 'case-1', currentStatus: 'READY_FOR_DOCUMENT_CHECKING', createdAt: '2026-09-29T01:00:00Z' };
  const persist = (confidence) => documentChecking.persistOutcome(caseRecord, { outcome: 'INCOMPLETE', result: result(confidence) });
  const taskTypes = () => queueDedupedTask.mock.calls.map(([, t]) => t.taskType);

  it('sure or unsure: no customer email, the case waits for a person, the team is told what to check', async () => {
    for (const confidence of [0.3, 0.95]) {
      jest.clearAllMocks();
      await persist(confidence);
      expect(Case.update.mock.calls[0][0]).toMatchObject({ currentStatus: 'DOCUMENTS_REVIEW' });
      expect(taskTypes()).toEqual(['DOCUMENTS_INCOMPLETE']);
      expect(queueDedupedTask.mock.calls[0][1].payload.held).toEqual(['Not met: Medical report present']);
    }
  });

  it('a person asked the customer for every finding (Ask the customer): the request goes out at once', async () => {
    await documentChecking.persistOutcome({ ...caseRecord, extractedFields: { askCustomer: { codes: ['NO_MEDICAL_REPORT'] } } }, { outcome: 'INCOMPLETE', result: result(0.95) });
    expect(Case.update.mock.calls[0][0]).toMatchObject({ currentStatus: 'INCOMPLETE' });
    expect(taskTypes()).toEqual(['MISSING_DOCUMENTS', 'DOCUMENTS_INCOMPLETE']);
  });

  it('customer document emails switched off: the case moves on, no customer email, and the team is told to ask', async () => {
    Setting.findAll.mockResolvedValue([{ key: 'emailCustomerForDocuments', value: false }]);
    const { CaseEvent } = require('../db/models');
    expect(await documentChecking.releaseMissingDocumentsEmail({ id: 'case-1', documentCheckResult: result(true) }, 'Ops (ops1)', 'Checked page 3')).toBe(true);
    expect(Case.update).toHaveBeenCalledWith({ currentStatus: 'INCOMPLETE' }, expect.anything());
    expect(CaseEvent.create.mock.calls.map(([e]) => e.newStatus)).toEqual(['INCOMPLETE', 'MISSING_DOCUMENT_EMAIL_NOT_SENT']);
    // Ask the customer on the review page: the same.
    await documentChecking.persistOutcome({ ...caseRecord, extractedFields: { askCustomer: { codes: ['NO_MEDICAL_REPORT'] } } }, { outcome: 'INCOMPLETE', result: result(0.95) });
    expect(taskTypes()).toEqual(['DOCUMENTS_INCOMPLETE']);
    expect(render('DOCUMENTS_INCOMPLETE', { caseId: 'case-1', issues: ['No medical report'] }).bodyText).toContain('Please contact the customer');
    Setting.findAll.mockResolvedValue([]);
    await require('../modules/settings/settings').getSettings();
    expect(render('DOCUMENTS_INCOMPLETE', { caseId: 'case-1', issues: ['No medical report'] }).bodyText).toContain('The customer has been asked');
  });

  it('a person confirms the documents are missing: the customer gets the request', async () => {
    const held = { id: 'case-1', documentCheckResult: result(true) };
    expect(await documentChecking.releaseMissingDocumentsEmail(held, 'Ops (ops1)', 'Checked page 3')).toBe(true);
    // SYSTEM_4 E4-11: what the person checked is kept in the case history.
    expect(require('../db/models').CaseEvent.create.mock.calls[0][0].message).toBe('Missing-documents request released by Ops (ops1) after review — comment: Checked page 3');
    expect(Case.update).toHaveBeenCalledWith({ currentStatus: 'INCOMPLETE' }, expect.objectContaining({ where: { id: 'case-1', currentStatus: 'DOCUMENTS_REVIEW' } }));
    expect(taskTypes()).toEqual(['MISSING_DOCUMENTS']);
    // The list keeps its own key, so the same list is not sent twice.
    expect(queueDedupedTask.mock.calls[0][1].dedupeKey).toBe('No medical report|after:');

    // The customer answered since (a text, or a wrong document): the same list has a new key, so it goes out again.
    jest.clearAllMocks();
    require('../db/models').EmailMessage.findOne.mockResolvedValueOnce({ id: 'msg-7' });
    await documentChecking.releaseMissingDocumentsEmail(held, 'Ops (ops1)');
    expect(queueDedupedTask.mock.calls[0][1].dedupeKey).toBe('No medical report|after:msg-7');

    Case.update.mockResolvedValueOnce([0]); // moved meanwhile
    expect(await documentChecking.releaseMissingDocumentsEmail(held, 'Ops (ops1)')).toBe(false);
  });
});

it('the team email says the customer has not been emailed and what to check', () => {
  const email = render('DOCUMENTS_INCOMPLETE', { caseId: 'c1', issues: ['No medical report'], held: ['Not met: Medical report present'] });
  expect(email.subject).toBe('(ULINK AI) Check before the customer is asked — Case c1 — 1 missing');
  expect(email.bodyText).toContain('ACTION NEEDED — the customer has NOT been asked yet. The case waits for you: Not met: Medical report present.');
  expect(email.bodyText).toContain('If the documents are missing, send the customer the draft below from the case page.');
  // The draft is in the notice (on Freshdesk: a private note on the ticket), so the team reads what the customer gets.
  expect(email.bodyText).toContain('Draft to the customer (sent when you release it):');
  expect(email.bodyText).toContain('1. No medical report');
  // Not held: the customer was asked, no draft.
  expect(render('DOCUMENTS_INCOMPLETE', { caseId: 'c1', issues: ['No medical report'] }).bodyText).not.toContain('Draft to the customer');
});

it('switches accept only known keys and true/false, saved with the rest of the form', async () => {
  await setSettings({ stpBlockOnReviewPoints: true }, 'admin', { transaction: 'tx' });
  expect(Setting.upsert).toHaveBeenCalledWith({ key: 'stpBlockOnReviewPoints', value: true, updatedBy: 'admin' }, { transaction: 'tx' });
  // Same messages as the STP settings form (one check for both, settingError — SYSTEM_4 phase A).
  await expect(setSettings({ somethingElse: true })).rejects.toThrow('Unknown switch somethingElse.');
  await expect(setSettings({ stpBlockOnReviewPoints: 'yes' })).rejects.toThrow('must be on or off');
});
