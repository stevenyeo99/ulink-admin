const { laneWhere, laneOrder } = require('../review-lane/marker');
const { sequelize, Sequelize, Case, CaseEvent } = require('../../db/models');
const config = require('../../config');
const { getMemberInfo } = require('./iasClient');
const { evaluate, memberRefNoIssue, memberNameIssue, idKey } = require('./checks');
const { checkExclusions } = require('./exclusionFlags');
const { checkBenefitEligibility } = require('./benefitEligibility');
const { checkMemberBalance, balanceIssue } = require('./memberBalance');
const { checkMemberExclusions } = require('./memberExclusion');
const { checkSameDateClaims } = require('./sameDateClaims');
const { entityMatch, personMatch, rememberedMatch } = require('../document-checking/identityJudgment');
const { lastReadSettings } = require('../settings/settings');
const { switchedOff, offNote } = require('../ai-checklist/switches');
const { CHECKS } = require('../ai-checklist/catalog');

// A member check's comparison in checks.hard (a switched-off check's is dropped, so it never reads as a match).
const HARD_CHECK_OF = { 'member:name': ['nameMatch'], 'member:dob': ['dobMatch'], 'member:policy': ['policyNoMatch'], 'member:bank': ['bankNameMatch', 'bankAccountNameMatch', 'bankAccountNumberMatch'] };
const { queueDedupedTask } = require('../shared/emailTaskQueue');
const { buildAssessmentSummary, assessmentSummaryText } = require('../assessment-summary/summary');
const { caseBasics } = require('../assessment-summary/journey');
const { forCase } = require('../llm-calls/log');

const BLOCK_NAME = 'member-verification';

async function logEvent(transaction, { caseId, prevStatus = null, newStatus, reasonCode = null, message = null }) {
  await CaseEvent.create({ caseId, blockName: BLOCK_NAME, prevStatus, newStatus, reasonCode, message }, { transaction });
}

/**
 * Not pure like document-checking's checkCase — this one makes the external IAS call, so
 * it's an async I/O step, not a dry-run-able pure function. The dev preview endpoint calls
 * this same function directly and just skips persistOutcome, same spirit as
 * claim-recognition's preview (real external call, no persistence).
 */
async function checkCase(caseRecord) {
  const extractedFields = caseRecord.extractedFields;
  if (!extractedFields) {
    throw new Error(`Case ${caseRecord.id} has no extractedFields (reached RECOGNIZED without extraction data)`);
  }

  const memberNrc = extractedFields.claimant?.claimant_nrc_passport;
  // accident_date is only populated for an actual accident/injury claim — an illness
  // reimbursement claim (the common case, e.g. an outpatient visit for a cold) genuinely has
  // no accident, so it's null there and appointment_date (the real visit date) is what
  // exists instead. Falling back to it here is what unblocks those cases from being stuck at
  // RECOGNIZED forever (confirmed 2026-08-26, case 3db18419-6e79-4cb4-b45e-82393926e80c
  // — a routine outpatient claim, never had an accident_date to begin with). An
  // accident/injury claim still prefers its own accident_date, unchanged.
  const treatmentDate = extractedFields.claim?.accident_date || extractedFields.claim?.appointment_date;
  const meplEffDate = treatmentDate?.replaceAll('-', '');
  if (!memberNrc || !meplEffDate) {
    throw new Error(`Case ${caseRecord.id} is missing claimant_nrc_passport or accident_date/appointment_date needed for IAS lookup`);
  }

  let iasResponse = await getMemberInfo({ memberNrc, meplEffDate });
  let foundByRefNo = false;
  // An API case: IAS finds no member under the NRC read from the claim form — ask again with the claim list's
  // mbrRefNo (owner, 2026-11-16). Only as a fallback: the NRC read from the form is always asked first.
  if (iasResponse?.success !== true && caseRecord.memberRefNo && idKey(caseRecord.memberRefNo) !== idKey(memberNrc)) {
    iasResponse = await getMemberInfo({ memberNrc: caseRecord.memberRefNo, meplEffDate });
    foundByRefNo = iasResponse?.success === true;
  }
  // The member's balance for each voucher (SYSTEM_5 member balance): only once IAS knows the member. A short voucher is
  // one more member finding (member:balance), listed after the member's own. The last check's head picks come back
  // with the case (caseRecord.memberVerifyResult), so a case re-checked every run is not picked again.
  const balance = iasResponse?.success === true
    ? await checkMemberBalance(extractedFields, iasResponse, caseRecord.memberVerifyResult?.balance?.picks)
    : null;
  // An unsure head with the holdUnsureBenefit switch on (SYSTEM_5 member balance phase C, both flows): a person chooses it
  // before the balance is judged — member problems first, then the head, then the balance (PRD 4.5).
  // The unsure vouchers' own balance lines wait for the person's head; the sure ones are judged now, with any member
  // problem, so an override at member review never skips a known shortfall.
  const holdUnsure = Boolean(balance?.unsure?.length) && lastReadSettings().holdUnsureBenefit;
  const issue = holdUnsure ? balanceIssue(balance.lines, balance.unsure) : balance?.issue;
  // Member checks a super admin switched off (AI checklist page, SYSTEM_5 phase B): skipped, listed as turned off.
  const off = await switchedOff();
  // Another claim in IAS with the same incurred date (owner 2026-11-12): after the balance, one more member finding
  // (member:same_date_claim). The claim being checked is left out by its claim number; an email case also matches its
  // own TPA case number (the same claim sent twice). Switched off: no IAS call.
  const caseNumber = caseRecord.source === 'API' ? null : extractedFields.claim?.insurer_case_number || null;
  const sameDate = iasResponse?.success === true && !off.has('member:same_date_claim')
    ? await checkSameDateClaims(extractedFields, iasResponse, { claimNo: caseRecord.claimNo, caseNumber })
    : null;
  // The member and policy exclusions in IAS, judged by meaning (SYSTEM_5 member exclusion): a likely match or an unsure
  // answer is one more member finding (member:exclusion). Switched off: no IAS or AI call.
  const exclusions = iasResponse?.success === true && !off.has('member:exclusion')
    ? await checkMemberExclusions(extractedFields, iasResponse, caseRecord.memberVerifyResult?.exclusions)
    : null;
  // The member of the IAS claim (API cases: claim intake's mbrRefNo) against the member the form names: listed first of
  // the extra findings (after the record's own, checks.js evaluate). Only once IAS found a member: no member is its own stop.
  const refNo = caseRecord.memberRefNo && iasResponse?.success === true && !off.has('member:ref_no')
    ? memberRefNoIssue({ formNrc: memberNrc, memberRefNo: caseRecord.memberRefNo, iasMemberRefNo: iasResponse.payload?.member?.MBR_REF_NO, foundByRefNo })
    : null;
  // The claimant name against the IAS member name (member:name). The AI is asked only when the title and spacing rule does
  // not decide, and its answer is kept for the next run: an unsure one too, as a difference, so a case waiting for a person
  // never passes on a later answer. Not compared when either name is missing.
  const claimantName = extractedFields.claimant?.claimant_name;
  const iasName = iasResponse?.payload?.member?.MBR_LAST_NAME;
  const names = rememberedMatch(caseRecord.memberVerifyResult?.nameComparisons,
    async (a, b) => (await entityMatch(a, b)) ?? { consistent: false, confidence: null, reason: 'The AI was not sure.' });
  const compareNames = iasResponse?.success === true && !off.has('member:name') && [claimantName, iasName].every((name) => /\p{L}/u.test(name ?? ''));
  const nameIssue = compareNames ? memberNameIssue(claimantName, iasName, await personMatch(claimantName, iasName, names.match)) : null;
  const extra = [refNo, nameIssue, issue, sameDate?.issue, exclusions?.issue].filter(Boolean);
  let result = evaluate(extractedFields, iasResponse, extra, off);
  // The policy contract exclusion (SOP §6.3; SYSTEM_5 contract exclusion, owner 2026-10-27): only once the other member
  // checks pass — a case still failing on e.g. a DOB mismatch is checked again on a later run anyway. A match is one more
  // member finding (member:contract_exclusion) that holds the case for a person. The AI answer is reused while the text
  // is unchanged, and kept while the check does not run, so a case at member review is not judged again every run.
  // No contractExclusion on the case: the check never ran (claim preparation keeps an overridden case from STP then).
  const previousContract = caseRecord.memberVerifyResult?.contractExclusion;
  const contractRuns = result.outcome === 'MEMBER_VERIFIED' && !off.has('POSSIBLE_EXCLUSION');
  const contract = contractRuns ? await checkExclusions(extractedFields, caseRecord.recognizedType, previousContract, iasResponse.payload?.memberPlans) : null;
  if (contract?.issue) result = evaluate(extractedFields, iasResponse, [...extra, contract.issue], off);
  // Ran with nothing to judge (no diagnosis or treatment text): nothing is kept. Not run: the last answer is kept.
  const contractExclusion = contractRuns ? (contract ? { fingerprint: contract.fingerprint, flag: contract.flag } : { fingerprint: null, flag: null }) : previousContract;
  if (result.checks.hard) result.checks.hard.nameMatch = compareNames ? !nameIssue : null;
  if (names.comparisons.length) result.nameComparisons = names.comparisons;
  if (contractExclusion) result.contractExclusion = contractExclusion;
  if (sameDate) result.sameDateClaims = { checked: sameDate.checked, note: sameDate.note, matches: sameDate.matches };
  if (exclusions) result.exclusions = { checked: exclusions.checked, note: exclusions.note, fingerprint: exclusions.fingerprint, events: exclusions.events };
  const memberOff = [...off].filter(([code]) => CHECKS.find((c) => c.code === code)?.section === 'member');
  if (memberOff.length) result.turnedOff = memberOff.map(([code, row]) => ({ code, note: offNote(row) }));
  for (const [code] of memberOff) for (const key of HARD_CHECK_OF[code] || []) if (result.checks?.hard) delete result.checks.hard[key];
  if (holdUnsure && result.outcome === 'MEMBER_VERIFIED') {
    result.outcome = 'BENEFIT_REVIEW';
    result.reasonCode = 'BENEFIT_UNSURE';
    result.reason = `The AI was not sure of the benefit of voucher ${balance.unsure.map((i) => i + 1).join(', ')}: a person chooses it.`;
  }
  const previousPicks = caseRecord.memberVerifyResult?.balance?.picks;
  if (balance) {
    result.balance = { checked: balance.checked, note: balance.note, picks: balance.picks, lines: balance.lines, unsure: balance.unsure || [], candidates: balance.candidates || [] };
  }
  else if (previousPicks) result.balance = { checked: false, note: 'IAS did not find the member.', picks: previousPicks, lines: [] };

  // The flags: the contract exclusion — while it holds the case too, so the clause, the confidence and the policyholder
  // notes stay on the case after a whole-check override — the bank warning (bank details differ from IAS, SYSTEM_5 bank
  // check: never a stop, never a review point), and, on a verified member, the benefit-eligibility warning (SOP §6.4). checkBenefitEligibility is free (no LLM), gated here for the same noise-reduction reason as the exclusion.
  // The bank notes — the warning, and the account number length not checked for a bank ULINK gave no length for — on a
  // held case too.
  const bankFlags = [result.bankWarning, result.bankNote].filter(Boolean);
  if (result.outcome === 'MEMBER_VERIFIED') {
    const eligibilityFlag = off.has('BENEFIT_NOT_ELIGIBLE') ? null : checkBenefitEligibility(extractedFields, iasResponse.payload?.memberPlans);
    result.flags = [
      ...(contract?.flag ? [contract.flag] : []),
      ...bankFlags,
      ...(eligibilityFlag ? [eligibilityFlag] : []),
    ];
  } else {
    result.flags = [...(contract?.flag ? [contract.flag] : []), ...bankFlags];
  }
  delete result.bankWarning;
  delete result.bankNote;

  // SOP §6.5 (available benefit balance): the IAS remaining balance per voucher, result.balance above (SYSTEM_5 member
  // balance) — it replaced the plan's filed limits (benefitLimits), which were never a remaining balance.

  return { caseId: caseRecord.id, outcome: result.outcome, result, iasResponse };
}

/**
 * MEMBER_VERIFY_ISSUE is internal-only (SOP §11: "hold and verify/escalate", never a
 * direct customer request — see email-sender/service.js's INTERNAL_ONLY_TASK_TYPES and
 * templates.js's renderMemberVerifyIssue), unlike document-checking's MISSING_DOCUMENTS.
 * So the payload carries the real diagnostic detail (reasonCode + the human-readable
 * `reason` checks.js's evaluate() already computed) for an ops reader, not a customer-safe
 * ISSUES.* line. dedupeKey is the reasonCode itself — a re-check that finds the exact same
 * problem doesn't requeue a duplicate notice.
 */
async function queueReviewRequiredEmail(transaction, caseRecord, result) {
  const caseId = caseRecord.id;
  await queueDedupedTask(transaction, {
    caseId,
    taskType: 'MEMBER_VERIFY_ISSUE',
    dedupeKey: result.reasonCode,
    // The AI assessment of what is known so far (the member check) — 17/09 meeting action #7.
    payload: { caseId, reasonCode: result.reasonCode, reason: result.reason, issues: result.issues, assessment: assessmentSummaryText(buildAssessmentSummary({ ...caseBasics(caseRecord), currentStatus: 'MEMBER_REVIEW_REQUIRED', memberVerifyResult: result })) },
  });
}

// checks.js's evaluate() returns the literal outcome 'MEMBER_VERIFIED' on a pass — that
// name describes what this block itself concluded, not the final Case.currentStatus to
// write. Since document-checking now runs after this block (swapped 2026-09-01) and is the
// one that sets the real MEMBER_VERIFIED gate ias-claim-preparation reads, a pass here must
// hand off to READY_FOR_DOCUMENT_CHECKING instead — writing 'MEMBER_VERIFIED' directly
// would let ias-claim-preparation pick the case up before document-checking ever ran it.
const OUTCOME_TO_STATUS = {
  MEMBER_VERIFIED: 'READY_FOR_DOCUMENT_CHECKING',
  MEMBER_REVIEW_REQUIRED: 'MEMBER_REVIEW_REQUIRED',
  // A person chooses an unsure benefit head (SYSTEM_5 member balance phase C). Not re-checked every run: it waits.
  BENEFIT_REVIEW: 'BENEFIT_REVIEW',
};

async function persistOutcome(caseRecord, outcome) {
  return sequelize.transaction(async (transaction) => {
    const prevStatus = caseRecord.currentStatus;
    const newStatus = OUTCOME_TO_STATUS[outcome.outcome];
    await Case.update(
      {
        currentStatus: newStatus,
        memberVerifyResult: outcome.result,
        iasMemberInfoResponse: outcome.iasResponse,
      },
      { where: { id: caseRecord.id }, transaction }
    );
    await logEvent(transaction, {
      caseId: caseRecord.id,
      prevStatus,
      newStatus,
      reasonCode: outcome.result.reasonCode,
      message: outcome.result.reasonCode || 'Member and coverage verified',
    });

    // No email queued on a pass here — the customer was already acknowledged at claim
    // recognition (DOCUMENT_COMPLETE_ACK, claim-recognition/service.js persistOutcome).
    if (outcome.outcome === 'MEMBER_REVIEW_REQUIRED') {
      await queueReviewRequiredEmail(transaction, caseRecord, outcome.result);
    }
  });
}

// lane: 'new' (the existing pipeline) or 'review' (the review lane, SYSTEM_5): which cases this run takes.
async function run({ lane = 'new', first = [] } = {}) {
  // Includes MEMBER_REVIEW_REQUIRED alongside RECOGNIZED — "recovery": a case that only
  // failed because of stale/lagging IAS data (or a since-corrected record) gets
  // re-evaluated on a later run instead of staying stuck until someone manually resets it
  // via /api/dev/cases/reset. Ordered by updatedAt (not createdAt) so a backlog of
  // still-failing retries doesn't starve freshly-RECOGNIZED cases of batch slots — every
  // run, the least-recently-touched cases go first regardless of which bucket they're in.
  // No retry cap/backoff for now — re-checked every run indefinitely; revisit if that
  // proves wasteful against a real IAS environment.
  const cases = await Case.findAll({
    // BENEFIT_REVIEW too (SYSTEM_5 member balance phase C): still waiting while holdUnsureBenefit is on, on its way once
    // it is off; the saved head picks are reused, so no AI call.
    where: { ...laneWhere(lane), currentStatus: { [Sequelize.Op.in]: ['RECOGNIZED', 'MEMBER_REVIEW_REQUIRED', 'BENEFIT_REVIEW'] } },
    limit: config.memberVerification.batchLimit,
    order: laneOrder(lane, first, [['updatedAt', 'ASC']]),
  });

  const results = [];
  for (const caseRecord of cases) {
    try {
      const outcome = await forCase(caseRecord.id, 'member-verification', () => checkCase(caseRecord)); // AI call log: this case
      await persistOutcome(caseRecord, outcome);
      results.push({ caseId: outcome.caseId, ok: true, outcome: outcome.outcome });
    } catch (error) {
      // Technical failure (IAS timeout/error, missing fields) — case is left at whichever
      // status it already had (RECOGNIZED or MEMBER_REVIEW_REQUIRED) and retried on the
      // next run, same pattern as document-checking's per-case try/catch.
      results.push({ caseId: caseRecord.id, ok: false, error: error.message });
    }
  }

  const processed = results.filter((r) => r.ok).length;
  const errors = results.filter((r) => !r.ok).map((r) => ({ caseId: r.caseId, error: r.error }));
  return { processed, errors };
}

module.exports = { run, checkCase };
