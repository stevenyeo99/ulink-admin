const config = require('../../config');
const { runApiJob } = require('../api-pipeline/runApiJob');
const { checkCase, missingDocumentItems, issuesDedupeKey } = require('../document-checking/service');
const { getSettings } = require('../settings/settings');
const { personDecides, heldDocumentPoints, unsurePassedPoints, amountOnly } = require('../document-checking/holdForReview');
const { correctionHold, askCovers, requestsReleased } = require('../ai-feedback/corrections');
const { buildAssessmentSummary, assessmentSummaryText } = require('../assessment-summary/summary');
const { caseBasics } = require('../assessment-summary/journey');
const { openRequests, withRequests, requestHold, requestedLines, customerDedupeKey } = require('../case-requests/requests');
const { checkCase: prepareClaim } = require('../ias-claim-preparation/service');
const { reviewNeeded } = require('../ias-claim-preparation/preparationReview');
const logger = require('../../utils/logger');

// api-document-checking: API case workflow job 5 (docs/imp/day1/api-case-workflow.md section 6.5).
//
//   input:  { 'api-claim-recognition': { recognizedType, extractedFields, ... } }
//   output: { outcome, documentCheckResult, email }
//
// The email flow's own document check, unchanged: document-checking's checkCase runs the whole
// checklist plus its entity-match judgments on the extracted fields. Runs after the member check
// (API_READY_FOR_DOCUMENT_CHECKING), same order as email. Its input is the OCR output, not the
// member check's: the checklist only needs the extracted fields.

// The customer email the email flow sends for each outcome, with the same payload and dedupe key
// (document-checking's queueMissingDocumentsEmail / queueCompleteAckEmail). Sent by api-email-sender.
function emailFor(result) {
  // Complete documents send nothing: the customer was acknowledged at api-claim-recognition.
  // Open reviewer lines are asked for even when every document is there (owner, 2026-12-29).
  const issues = missingDocumentItems(result);
  if (!issues.length) return null;
  return { taskType: 'MISSING_DOCUMENTS', audience: 'customer', payload: { issues }, dedupeKey: customerDedupeKey(result) };
}

// An API case's case number comes from IAS at intake (Case.tpaCaseNumber), not from the documents: a Claim Notification
// form prints none, and the "Case Number" check failed on it (AYA-CL-26016756). The IAS value always wins.
function withIasCaseNumber(extractedFields, tpaCaseNumber) {
  if (!extractedFields || !tpaCaseNumber) return extractedFields;
  return { ...extractedFields, claim: { ...extractedFields.claim, insurer_case_number: tpaCaseNumber } };
}

// The claim preparation findings at the document stop (UAT 17/11, owner 2026-11-19): when this check stops the case for a
// person, claim preparation runs as a preview, so the review page shows the document findings and the claim findings
// (diagnosis code, voucher benefits, vitamins, STP) at one stop, and the person decides both in one visit. Nothing goes
// to IAS: only the real claim preparation job builds the revision. The person's choices (preparation-review) are used
// here and later, so claim preparation does not stop again for them. A preview that fails (the AI or IAS does not
// answer) never stops the document check: the case page says so, and claim preparation asks again after the stop.
async function preparationPreview(caseRecord, input, extractedFields, recognizedType, documentCheckResult) {
  const member = input['api-member-verification'];
  if (!member?.iasMemberInfoResponse) return null;
  try {
    const prepared = await prepareClaim({
      id: caseRecord.id, source: caseRecord.source, claimNo: caseRecord.claimNo, createdAt: caseRecord.createdAt,
      memberVerifyResult: member.memberVerifyResult, iasMemberInfoResponse: member.iasMemberInfoResponse,
      documentCheckResult, extractedFields, recognizedType, preparationChoice: input['preparation-review'] || null,
    });
    const claimPrepMeta = prepared.claimPrepMeta;
    return { claimPrepMeta, review: reviewNeeded(claimPrepMeta, await getSettings()), isStp: prepared.isStp ?? null };
  } catch (error) {
    logger.warn(`Claim preparation preview failed for case ${caseRecord.id}: ${error.message}`);
    return { error: error.message };
  }
}

const JOB = 'api-document-checking';

const OUTCOME_TO_STATUS = {
  DOCUMENT_CHECKED: 'API_DOCUMENTS_VERIFIED',
  INCOMPLETE: 'API_INCOMPLETE',
};

async function processCase({ caseRecord, input }) {
  const { extractedFields, recognizedType } = input['api-claim-recognition'];
  const checked = await checkCase({
    id: caseRecord.id, extractedFields: withIasCaseNumber(extractedFields, caseRecord.tpaCaseNumber), recognizedType,
    documentCheckResult: input[JOB]?.documentCheckResult, // its last result: an AI comparison of the same two names is not asked again
  });
  const { outcome } = checked;
  // A reviewer's own lines (SYSTEM_4 E4-28) go on the result; open ones hold a pass for a person whatever the switch.
  const result = withRequests(checked.result, await openRequests(caseRecord.id));
  // A reviewer decided the case (Ask the customer, own lines: SYSTEM_5 review actions 4.9, 4.10): the request goes out.
  const released = requestsReleased(extractedFields);
  const requested = released ? [] : requestHold(result);
  if (!OUTCOME_TO_STATUS[outcome]) throw new Error(`Unexpected document check outcome: ${outcome}`);

  // Only the amount check failed (owner 2026-11-12, UAT AYA-CL-26034500): no stop here and no customer email — on to
  // claim preparation, which stops at API_PREPARATION_REVIEW before the revise. A person corrects the line amounts (or
  // marks the check OK) and decides the preparation on one page. "Ask the customer" chosen: the normal request below.
  // Not with a point a person must decide first (personDecides): that waits here with the amounts.
  if (!askCovers(result, extractedFields) && amountOnly(result) && !personDecides(result)) {
    return {
      output: { outcome, documentCheckResult: result, checkedAt: new Date().toISOString(), email: null },
      nextStatus: OUTCOME_TO_STATUS[outcome],
      message: `Documents: ${result.issues.join('; ')} — on to claim preparation, which waits for a person before the revision (customer not emailed)`,
    };
  }

  // Every request for missing documents waits for a person (owner, 2026-12-14): the case waits (API_DOCUMENTS_REVIEW)
  // instead of going on to a suspended revision; the customer email is kept aside (heldEmail) and sent only when the
  // person releases it (POST /api/cases/:id/release-missing-documents). Only a person's own decision (Ask the customer
  // covering every finding) goes out at once. After a person corrected items (SYSTEM_4 E4-12), that is said too.
  const unsure = askCovers(result, extractedFields) ? [] : [
    ...heldDocumentPoints(result),
    ...correctionHold(result, extractedFields),
  ];
  if (unsure.length) {
    const draftItems = missingDocumentItems(result);
    const issuesKey = issuesDedupeKey(draftItems);
    const assessment = assessmentSummaryText(buildAssessmentSummary({
      ...caseBasics(caseRecord), recognizedType, currentStatus: 'API_DOCUMENTS_REVIEW', documentCheckResult: result,
      memberVerifyResult: input['api-member-verification']?.memberVerifyResult,
    }));
    return {
      output: {
        outcome,
        documentCheckResult: result,
        checkedAt: new Date().toISOString(),
        heldEmail: emailFor(result),
        preparationPreview: await preparationPreview(caseRecord, input, extractedFields, recognizedType, result),
        email: { taskType: 'DOCUMENTS_INCOMPLETE', audience: 'internal', payload: { caseId: caseRecord.id, claimNo: caseRecord.claimNo, issues: result.issues, held: unsure, draftItems, assessment }, dedupeKey: `held|${issuesKey}` },
      },
      nextStatus: 'API_DOCUMENTS_REVIEW',
      message: `Documents incomplete: ${result.issues.join('; ')} — customer email held for a person: ${unsure.join('; ')}`,
    };
  }

  // Every Ask the customer finding was fixed by a revised value, but the reviewer's own lines are open: they still go to
  // the customer, as *Save and request* does (requestsController): the customer's email here, then the suspended revision,
  // whose team email has the lines (api-claim-revision).
  const lines = released && result.passed ? requestedLines(result) : [];
  if (lines.length) {
    return {
      output: { outcome: 'INCOMPLETE', documentCheckResult: result, checkedAt: new Date().toISOString(), email: emailFor(result) },
      nextStatus: 'API_INCOMPLETE',
      message: `Documents complete — the reviewer's lines go to the customer: ${lines.join('; ')}`,
    };
  }

  // Passed, but the AI was unsure about an item (settings.holdUnsureDocumentPass, SYSTEM_4 E4-09): a person confirms
  // (API_DOCUMENTS_UNSURE) before the IAS revision; confirmed, it continues as documents complete.
  const unsurePassed = result.passed ? unsurePassedPoints(result) : [];
  if (requested.length || (unsurePassed.length && (personDecides(result) || (await getSettings()).holdUnsureDocumentPass))) {
    return {
      output: {
        outcome, documentCheckResult: result, checkedAt: new Date().toISOString(), email: null,
        preparationPreview: await preparationPreview(caseRecord, input, extractedFields, recognizedType, result),
      },
      nextStatus: 'API_DOCUMENTS_UNSURE',
      message: requested.length
        ? `Documents complete — a person checks the requested lines first: ${requested.join('; ')}`
        : `Documents complete — a person confirms first: the AI was unsure about ${unsurePassed.join('; ')}`,
    };
  }

  const nextStatus = OUTCOME_TO_STATUS[outcome];
  return {
    output: {
      outcome,
      documentCheckResult: result,
      // When the documents were checked (kept for the record; claim preparation sends its own date to IAS).
      checkedAt: new Date().toISOString(),
      email: emailFor(result),
    },
    nextStatus,
    message: result.passed ? 'Documents complete' : `Documents incomplete: ${result.issues.join('; ')}`,
  };
}

const job = {
  name: JOB,
  inputStatus: 'API_READY_FOR_DOCUMENT_CHECKING',
  inputs: ['api-claim-recognition'],
  // preparation-review: a person's claim preparation choices, for the preview at the document stop.
  optionalInputs: ['api-member-verification', 'preparation-review', JOB],
  batchLimit: config.documentChecking.batchLimit,
  process: processCase,
};

module.exports = { run: (options) => runApiJob(job, options), job, emailFor };
