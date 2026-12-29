// SYSTEM_4 E4-21: "Next" at the top of the case page — what has to happen and who does it, built by rules from the
// stored results (no LLM call).

jest.mock('../db/models', () => ({ Setting: { findAll: jest.fn(async () => []) } }));

const { Setting } = require('../db/models');
const { getSettings } = require('../modules/settings/settings');
const { nextAction } = require('../modules/assessment-summary/nextAction');
const { CASE_STATUSES } = require('../modules/case-status/catalog');

const summaryWith = (...lines) => ({ lines });
const point = (decision, confidence = null) => ({ decision, confidence, review: { reason: 'AI unsure' } });

beforeEach(async () => { Setting.findAll.mockResolvedValue([]); await getSettings(); });

it('names the unsure points with their confidence for a passed-but-unsure case', () => {
  const next = nextAction({ currentStatus: 'API_DOCUMENTS_UNSURE' }, summaryWith(point('Patient name', '0.62'), { decision: 'Voucher present', review: null }));
  expect(next).toEqual({
    text: 'Step 1 of 2: documents. The documents passed, but the AI was unsure about: Patient name (62%). Check them against the documents, then Confirm and continue.',
    who: 'Claims team',
    act: true,
  });
});

it('leaves out points a person already overrode, and caps the list at three', () => {
  const lines = [point('A', '0.5'), { ...point('B'), overridden: { at: 'x' } }, point('C'), point('D'), point('E')];
  expect(nextAction({ currentStatus: 'MEMBER_REVIEW_REQUIRED' }, summaryWith(...lines)).text)
    .toBe('Member check issue: A (50%); C; D and 1 more. Fix IAS (the case is re-checked every run), or Override and continue.');
});

it("uses the job's own words for manual reading and IAS refusals", () => {
  const events = [{ newStatus: 'API_MANUAL_REVIEW', message: 'Documents too long for the AI: about 31,000 tokens, limit 24,976. A person reads them.' }];
  expect(nextAction({ currentStatus: 'API_MANUAL_REVIEW' }, null, events).text)
    .toBe('Documents too long for the AI: about 31,000 tokens, limit 24,976. A person reads them. Read the documents and handle the claim manually.');
  const refused = [{ newStatus: 'API_CLAIM_REVISION_FAILED', message: 'Claim already exists' }];
  expect(nextAction({ currentStatus: 'API_CLAIM_REVISION_FAILED' }, null, refused)).toMatchObject({ text: 'IAS refused it: Claim already exists. Fix the cause in IAS, then Try again on this page.', act: true });
});

it('waits for the customer; a held request waits for a person to send it', () => {
  const fields = { currentStatus: 'API_CLAIM_SUSPENDED', documentCheckResult: { issues: ['No medical report'] } };
  expect(nextAction(fields)).toEqual({ text: "Waiting for the customer: No medical report. Missing documents do not stop the claim: it waits in IAS as suspended until they come. The system reads the customer's email reply and uploads its documents. If the documents come in another way, upload them on this page.", who: 'Customer', act: false });
  expect(nextAction({ currentStatus: 'API_REQUEST_REVIEW', heldRequest: { heldFor: ['no claim documents were received'], issues: ['We did not receive any claim documents.'] } }).text)
    .toBe('The case waits for you: no claim documents were received. Read the email draft (We did not receive any claim documents.), then press "Send the request to the customer".');
});

it('customer document emails switched off: names the button as the case page shows it', async () => {
  Setting.findAll.mockResolvedValue([{ key: 'emailCustomerForDocuments', value: false }]);
  await getSettings();
  expect(nextAction({ currentStatus: 'API_REQUEST_REVIEW' }).text).toContain('press "Continue without an email"');
});

it('hands a non-STP claim to JD3 with the STP reason, and says nothing is left for STP', () => {
  const nonStp = { currentStatus: 'API_CLAIM_REVISED', isStp: false, claimPrepMeta: { stp: { reasons: ['Vitamins / supplements on voucher 2 — a person approves.'] } } };
  expect(nextAction(nonStp)).toEqual({ text: 'JD3 approves the claim in IAS. Not STP because: Vitamins / supplements on voucher 2 — a person approves.', who: 'JD3', act: true });
  expect(nextAction({ currentStatus: 'API_CSR_SENT', isStp: true })).toMatchObject({ text: 'Nothing to do — paid by STP; the settlement report was sent.', act: false });
});

it('has a sentence for every status in the catalog', () => {
  for (const status of Object.keys(CASE_STATUSES)) {
    const next = nextAction({ currentStatus: status });
    expect({ status, ok: typeof next.text === 'string' && next.text.length > 10 }).toEqual({ status, ok: true });
    if (CASE_STATUSES[status].group === 'needs_review') expect({ status, act: next.act }).toEqual({ status, act: true });
  }
});

it('documents review: names why the case waits and what is missing', () => {
  const fields = {
    currentStatus: 'API_DOCUMENTS_REVIEW',
    documentsHeldFor: ['a person corrected items on this case and sends the request'],
    documentCheckResult: { issues: ['Need to fill treatment date in the eye test record'] },
  };
  expect(nextAction(fields).text).toBe('Step 1 of 2: documents. The case waits for you (a person corrected items on this case and sends the request). Missing: Need to fill treatment date in the eye test record. Check the documents: if they are missing, read the email draft on the case page and press "Documents are missing — send the request to the customer"; if they are fine, override.');
  // Email case, nothing stored about why: the customer is not asked until a person sends the request.
  expect(nextAction({ currentStatus: 'DOCUMENTS_REVIEW', documentCheckResult: { issues: ['No Medical Report(s)'] } }).text)
    .toBe('The customer is not asked until you send the request. Missing: No Medical Report(s). Check the documents: if they are missing, read the email draft on the case page and press "Documents are missing — send the request to the customer"; if they are fine, override.');
});

it('preparation review: says the documents are done, or names what is missing, that the claim goes suspended and who asks', () => {
  const fields = { currentStatus: 'API_PREPARATION_REVIEW', claimPrepMeta: { review: { diagnosis: true, vouchers: [] } } };
  expect(nextAction(fields).text).toBe('Step 2 of 2: the documents are done. Check the diagnosis code before the revision goes to IAS. If the customer must send more, add your own lines on the case page.');

  const incomplete = { ...fields, documentCheckResult: { issues: ['Need to fill treatment date in the eye test record'] } };
  const said = 'Step 2 of 2: check the diagnosis code before the revision goes to IAS. The documents are incomplete (Need to fill treatment date in the eye test record), so the claim goes to IAS as suspended.';
  expect(nextAction(incomplete).text).toBe(`${said} The customer is emailed for them. If the customer must send more, add your own lines on the case page.`);
});

// UAT 17/11 (owner 2026-11-19): the claim preparation preview is ready, so the document stop is one review with one save.
it('at the document stop with a ready claim preview, asks for one review of both', () => {
  const preparationPreview = { claimPrepMeta: { lines: [] } };
  // The vitamins are decided in the claim panel: not counted.
  const vitamins = { decision: 'Vitamins / supplements', code: 'VITAMIN_OR_SUPPLEMENT', review: { reason: 'x' } };
  const review = nextAction({ currentStatus: 'API_DOCUMENTS_REVIEW', preparationPreview }, summaryWith({ decision: 'Voucher amount', review: { reason: 'x' } }, vitamins));
  expect(review.text).toBe('Documents and claim preparation: 1 finding needs your decision. Decide each one and check the claim preparation below it on the review page, then Save all and check again.');
  const unsure = nextAction({ currentStatus: 'API_DOCUMENTS_UNSURE', preparationPreview }, summaryWith(point('Patient name', '0.62')));
  expect(unsure.text).toBe('Documents and claim preparation: the documents passed, but the AI was unsure about: Patient name (62%). Check them and the claim preparation below them on the review page: save your claim choices, then Confirm and continue.');
  // A failed preview, or an email case: as before.
  expect(nextAction({ currentStatus: 'API_DOCUMENTS_REVIEW', preparationPreview: { error: 'IAS down' } }, summaryWith({ decision: 'Voucher amount', review: { reason: 'x' } })).text).toMatch(/^Step 1 of 2: documents\./);
  expect(nextAction({ currentStatus: 'DOCUMENTS_REVIEW', preparationPreview }, summaryWith({ decision: 'Voucher amount', review: { reason: 'x' } })).text).toMatch(/^1 finding needs your decision\./);
  expect(nextAction({ currentStatus: 'API_DOCUMENTS_UNSURE', preparationPreview: { error: 'IAS down' } }, summaryWith(point('Patient name', '0.62'))).text).toMatch(/^Step 1 of 2: documents\./);
});

it('at one review, the vitamins found are decided in the claim panel: not counted, not named', () => {
  const preparationPreview = { claimPrepMeta: { lines: [] } };
  const vitamins = { decision: 'Vitamins / supplements', code: 'VITAMIN_OR_SUPPLEMENT', review: { reason: 'x' } };
  // Only the vitamins open: no "Step 1 of 2" text.
  expect(nextAction({ currentStatus: 'API_DOCUMENTS_REVIEW', preparationPreview }, summaryWith(vitamins)).text).toMatch(/^Documents and claim preparation: /);
  expect(nextAction({ currentStatus: 'API_DOCUMENTS_UNSURE', preparationPreview }, summaryWith(vitamins, point('Patient name', '0.62'))).text).toContain('unsure about: Patient name (62%).');
  // Without one review they count as before.
  expect(nextAction({ currentStatus: 'API_DOCUMENTS_REVIEW' }, summaryWith(vitamins)).text).toMatch(/^Step 1 of 2: documents\. 1 finding needs/);
});

it('a held request with every line marked done: nothing to send', () => {
  const text = nextAction({ currentStatus: 'API_REQUEST_REVIEW', heldRequest: { heldFor: ['x'], issues: [] } }).text;
  expect(text).toContain('nothing to send');
  expect(text).not.toContain('Send the request to the customer');
});
