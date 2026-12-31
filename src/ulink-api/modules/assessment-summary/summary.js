// assessment-summary: the AI claim-assessment summary (docs/imp/demo/API DAY1/PREV_FEEDBACK/SUMMARY_REQUIREMENT.md).
//
// Turns the results a case already has into an explanation trail: for each decision the system or the
// AI made — what it decided, why, how sure, how that was verified — and, where a person should look,
// why (review reason) and who might be wrong. Built by rules from stored results only: no LLM call, no
// DB access, no side effects, so it is safe to call from anywhere (console, emails, review queue).
//
// Input: case fields as the email flow stores them on ulink_cases — memberVerifyResult,
// documentCheckResult, claimPrepMeta, isStp. API cases pass apiCaseView(steps) (api-pipeline/caseView.js),
// which maps their step outputs onto the same names. Any field may be missing (a case part-way through).

const { buildCaseJourney, caseJourneyText } = require('./journey');
// Exclusion clause wording by number — for flags stored before the clause text was kept on the flag
// (2026-09-29). Static, hand-transcribed policy text (the same list the clause table is seeded from).
const CLAUSE_TEXT = Object.fromEntries(require('../../scripts/seeds/ayaHealthExclusionClauses').clauses.map((c) => [c.clauseRef, c.clauseText]));

// At or below the AI confidence threshold (System settings page, default 70% — SYSTEM_4 E4-07) an AI result is a review
// point. Separate from the 0.5 below which the judges (identityJudgment, diagnosisPicker, benefitPicker,
// policy-exclusion judge) drop an answer as unusable: a 0.5–0.7 answer is kept, and counts as unsure.
const { lastReadSettings } = require('../settings/settings');
const { correctionText } = require('../ai-feedback/corrections');

const isLowConfidence = (confidence) => confidence != null && confidence <= lastReadSettings().aiConfidenceThreshold;

// How a result was reached — how far a reviewer can trust it on its own.
const VERIFIED = {
  RULE: 'Rule',                    // plain comparison / calculation
  CROSS_CHECK: 'Cross-checked',    // AI reading agrees with an independent source (IAS, another page, a sum)
  AI: 'AI self-rated',             // only the model's own confidence — a hint, not proof
  PERSON: 'Corrected by a person', // a reviewer set it (SYSTEM_4 E4-12)
  ASKED: 'Asked by a person',       // a reviewer's own line; the AI cannot check it (SYSTEM_4 E4-28)
};

// Why a person should look, who might be wrong, and what to check first.
const REVIEW = {
  AI_UNSURE: { reason: 'AI unsure', mightBeWrong: ['AI judgment'], check: "Check the AI's result against the documents." },
  UNREADABLE: { reason: 'Unreadable', mightBeWrong: ['AI vision', 'Customer'], check: 'Look at the document image yourself.' },
  DATA_MISMATCH: { reason: 'Data mismatch', mightBeWrong: ['Customer', 'AI vision', 'IAS record'], check: 'Compare the document, IAS and the customer; decide which is right.' },
  MISSING: { reason: 'Missing information', mightBeWrong: ['Customer', 'AI vision'], check: 'Confirm it is really missing, then ask the customer.' },
  RULE_HOLD: { reason: 'Rule hold', mightBeWrong: [], check: 'Apply the policy rule.' },
  // A lab or imaging voucher dated off the medical record, that the doctor's follow-up does not explain (labFollowUp.js).
  LATER_TEST: { reason: 'Lab or imaging test on a later date', mightBeWrong: ['Customer', 'AI vision'], check: "See if the doctor ordered the test or a follow-up in the medical record. If not, ask the customer." },
  VITAMINS: { reason: 'Vitamins / supplements', mightBeWrong: ['AI vision'], check: 'Check the voucher items; a person approves the claim (no STP).' },
  // A reviewer's own lines (SYSTEM_4 E4-28 / E4-29): the AI cannot check them.
  // SYSTEM_5 member balance phase C: the AI was unsure of a voucher's benefit head; a person chooses it.
  CHOOSE_BENEFIT: { reason: 'Choose the benefit', mightBeWrong: ['AI judgment'], check: "Choose each unsure voucher's benefit head from the member's plan." },
  REQUESTED: { reason: 'Reviewer checklist open', mightBeWrong: ['Customer'], check: 'Check the documents against each line of the reviewer checklist; mark the ones that arrived done, then confirm.' },
};

const MEMBER_REVIEW = {
  COVERAGE_NOT_ACTIVE: REVIEW.RULE_HOLD,
  MEMBER_NOT_FOUND: REVIEW.DATA_MISMATCH,
  THAILAND_PLAN_ONLY: REVIEW.RULE_HOLD,
  MEMBER_DETAILS_MISMATCH: REVIEW.DATA_MISMATCH,
  BANK_DETAILS_MISMATCH: REVIEW.DATA_MISMATCH,
  BALANCE_NOT_ENOUGH: REVIEW.RULE_HOLD,
  POSSIBLE_MEMBER_EXCLUSION: REVIEW.RULE_HOLD,
  POSSIBLE_EXCLUSION: REVIEW.RULE_HOLD,
};

const MEMBER_CHECK_LABELS = {
  coverageActive: 'coverage active',
  nameMatch: 'claimant name',
  dobMatch: 'date of birth',
  bankNameMatch: 'bank name',
  bankAccountNameMatch: 'bank account name',
  bankAccountNumberMatch: 'bank account number',
  policyNoMatch: 'policy number',
};

// Document checks whose confidence comes from agreement between two readings, not the model's own score.
const CROSS_CHECKED_DOCUMENT_CODES = new Set(['VOUCHER_AMOUNT_MISMATCH', 'TREATMENT_DATE_INCONSISTENT', 'INVOICE_DATE_INCONSISTENT']);

// A failed document check: what kind of problem it is.
const DOCUMENT_REVIEW = {
  INCOMPLETE_MEDICAL_REPORT: REVIEW.UNREADABLE,
  UNCLEAR_VOUCHER: REVIEW.UNREADABLE,
  MISSING_VOUCHER: REVIEW.MISSING,
  NO_MEDICAL_REPORT: REVIEW.MISSING,
  EYE_TEST_SLIP_UNDATED: REVIEW.MISSING,
  MISSING_BANK_INFO: REVIEW.MISSING,
  INCOMPLETE_CLAIM_FORM: REVIEW.MISSING,
  MISSING_VOUCHER_BREAKDOWN: REVIEW.MISSING,
  MISSING_MANDATORY_FIELD: REVIEW.MISSING,
};

// The checklist's own reasons for these are written for developers ("medical_record.legible is false").
const PLAIN_DOCUMENT_REASONS = {
  MISSING_VOUCHER: 'No voucher or invoice was found in the submitted documents.',
  NO_MEDICAL_REPORT: 'No medical record was found in the submitted documents.',
  INCOMPLETE_MEDICAL_REPORT: 'A medical record was found but could not be read clearly.',
  MISSING_BANK_INFO: 'Bank name, account name and account number are all missing.',
};

// The checklist's labels name the problem ("… does not appear to match …"); a reviewer reads a decision,
// so each check gets a neutral name. Unknown codes fall back to the checklist label.
const DOCUMENT_DECISIONS = {
  INCOMPLETE_CLAIM_FORM: 'Claim form complete (diagnosis in section B)',
  MISSING_VOUCHER: 'Voucher present',
  NO_MEDICAL_REPORT: 'Medical record present',
  EYE_TEST_SLIP_UNDATED: 'Eye test slip dated',
  UNCLEAR_VOUCHER: 'Voucher readable',
  INCORRECT_VOUCHER: 'Voucher correct',
  MISSING_VOUCHER_BREAKDOWN: 'Pharmacy breakdown on voucher',
  VOUCHER_AMOUNT_MISMATCH: 'Voucher amount matches claimed amount',
  INCOMPLETE_MEDICAL_REPORT: 'Medical record readable',
  MISSING_BANK_INFO: 'Bank information present',
  TREATMENT_DATE_INCONSISTENT: 'Treatment date matches medical record',
  INVOICE_DATE_INCONSISTENT: 'Invoice date matches medical record',
  DELEGATION_LETTER_REQUIRED: 'Bank account holder is the claimant (or delegation letter)',
  DELEGATION_PAYEE_INCONSISTENT: 'Delegation letter payee matches bank account holder',
  PATIENT_NAME_INCONSISTENT: 'Claimant name matches medical record',
  PROVIDER_NAME_INCONSISTENT: 'Doctor name matches medical record',
  HOSPITAL_NAME_INCONSISTENT: 'Hospital/clinic name matches medical record',
  DIAGNOSIS_TREATMENT_INCONSISTENT: 'Medical record supports diagnosis/treatment',
  INVOICE_NAME_INCONSISTENT: 'Claimant name matches invoice',
};

const NOT_RECORDED = 'Reason not recorded';

const amount = (value) => Number(value).toLocaleString('en-US');

function formatConfidence(confidence) {
  return confidence == null ? null : Number(confidence).toFixed(2);
}

// brief: optional short form of `why` for "why the case went this way" (journey.js), when `why` is long.
// code: the check, where another part of the system picks the line out (the vitamins found: nextAction.js one review).
function line({ decision, result, status, why, confidence = null, verified, review = null, brief = null, code = null }) {
  return { decision, result, status, why: why || NOT_RECORDED, confidence, verified, review, ...(brief ? { brief } : {}), ...(code ? { code } : {}) };
}

// A result the AI rated at or below the threshold is worth a look even when it passed.
function lowConfidenceReview(confidence) {
  return isLowConfidence(confidence) ? REVIEW.AI_UNSURE : null;
}

// The balance lines of one check (the member check's, or claim preparation's second check): a summary line, or a
// "not checked" line with the reason. Nothing when the check never ran.
function balanceLines(decision, balance) {
  if (!balance) return [];
  if (!balance.checked) {
    return balance.note ? [line({ decision, result: 'Not checked', status: 'ok', why: balance.note, verified: VERIFIED.RULE })] : [];
  }
  // Vouchers still waiting for a person's head (Choose the benefit) are not judged yet.
  const waiting = (l) => (balance.unsure || []).includes((l.voucher ?? 0) - 1);
  const short = (balance.lines || []).filter((l) => l.enough === false && !waiting(l));
  const why = [
    (balance.lines || []).map((l) => (waiting(l) ? `Voucher ${l.voucher}: waiting for a person to choose the benefit` : l.text)).join('; '),
    // Claim preparation's check: a shortfall none left uncovered is one a person bypassed at member review.
    short.length && Array.isArray(balance.uncovered) && !balance.uncovered.length ? 'A person bypassed the shortfall at member review.' : null,
  ].filter(Boolean).join(' ');
  return [line({ decision, result: short.length ? 'Not enough - suggestion to reject' : 'Enough', status: short.length ? 'issue' : 'ok', why: why ? `${why.replace(/\.$/, '')}.` : null, verified: VERIFIED.CROSS_CHECK })];
}

function memberLines(memberVerifyResult) {
  if (!memberVerifyResult) return [];
  const { outcome, reasonCode, reason, checks, flags, accepted = [] } = memberVerifyResult;
  // Member findings a person marked OK one by one (member-verification/checks.js): who and why, on the member line.
  const acceptedText = accepted.length
    ? `Accepted by a person: ${accepted.map((a) => `${a.reason} — ${a.by}: ${a.acceptedReason}`).join('; ')}.`
    : null;
  const hard = checks?.hard || {};
  const labelsWhere = (value) => Object.keys(MEMBER_CHECK_LABELS).filter((key) => hard[key] === value).map((key) => MEMBER_CHECK_LABELS[key]);

  const lines = [];
  // BENEFIT_REVIEW: the member itself matched IAS — only a voucher's benefit head waits for a person (line below).
  if (outcome === 'MEMBER_VERIFIED' || outcome === 'BENEFIT_REVIEW') {
    const matched = labelsWhere(true);
    const notChecked = labelsWhere(null);
    lines.push(line({
      decision: 'Member check',
      result: 'Verified',
      status: 'ok',
      why: [
        matched.length ? `Matches IAS: ${matched.join(', ')}.` : null,
        notChecked.length ? `Not compared (no value to compare): ${notChecked.join(', ')}.` : null,
        acceptedText,
      ].filter(Boolean).join(' '),
      verified: VERIFIED.CROSS_CHECK,
    }));
    if (outcome === 'BENEFIT_REVIEW') {
      lines.push(line({ decision: 'Benefit head', result: 'A person chooses', status: 'issue', why: reason, verified: VERIFIED.CROSS_CHECK, review: REVIEW.CHOOSE_BENEFIT }));
    }
  } else if (outcome) {
    lines.push(line({
      decision: 'Member check',
      result: reasonCode || outcome,
      status: 'issue',
      why: [reason, acceptedText].filter(Boolean).join(' '),
      verified: VERIFIED.CROSS_CHECK,
      review: MEMBER_REVIEW[reasonCode] || REVIEW.DATA_MISMATCH,
    }));
  }

  // The member balance (SYSTEM_5 member balance): one line per voucher, with the benefit type and head codes. A short
  // voucher is also a member finding (member:balance) — the review point sits on the member line above, not here.
  lines.push(...balanceLines('Member balance', memberVerifyResult.balance));
  // Another claim in IAS with the same incurred date (owner 2026-11-12). A match is also a member finding — the review
  // point sits on the member line above.
  // The claim numbers are in the result too: the console folds a long reason (STP-PROD_Fix 11/12 item 5).
  const sameDate = memberVerifyResult.sameDateClaims;
  const claimName = (m) => m.claimNo || m.tpaCaseNumber || '(no claim number)';
  if (sameDate) {
    lines.push(line({
      decision: 'Same incurred date in IAS',
      result: !sameDate.checked ? 'Not checked' : sameDate.matches.length ? `Found ${sameDate.matches.length}: ${sameDate.matches.map(claimName).join(', ')}` : 'None',
      status: !sameDate.checked ? 'not_checked' : sameDate.matches.length ? 'issue' : 'ok',
      why: !sameDate.checked ? sameDate.note
        : sameDate.matches.length ? sameDate.matches.map((m) => `Claim ${claimName(m)}${m.dates.length ? ` on ${m.dates.join(', ')}` : ''}${m.sameCaseNumber ? ` (same TPA case number ${m.tpaCaseNumber})` : ''}`).join('; ')
          : 'IAS holds no other claim with the same incurred date.',
      verified: VERIFIED.RULE,
    }));
  }
  // The member and policy exclusions in IAS, judged by meaning (SYSTEM_5 member exclusion): each counted event with its
  // level and the AI's answer. A match is also a member finding — the review point sits on the member line above.
  const exclusions = memberVerifyResult.exclusions;
  if (exclusions) {
    const counted = (exclusions.events || []).filter((e) => e.counted);
    lines.push(line({
      decision: 'Exclusions in IAS',
      result: !exclusions.checked ? 'Not checked' : counted.some((e) => e.match) ? 'Possible exclusion' : counted.length ? 'None apply' : 'None',
      status: !exclusions.checked ? 'not_checked' : counted.some((e) => e.match) ? 'issue' : 'ok',
      why: !exclusions.checked ? exclusions.note
        : counted.length ? counted.map((e) => `${e.level} exclusion: "${e.description ?? '(no description)'}" — ${e.match ? (e.applies === true ? 'applies' : 'not sure') : 'does not apply'}${e.reason ? `: ${e.reason}` : ''}`).join('; ')
          : 'IAS holds no exclusion for this member or policy.',
      verified: counted.some((e) => e.judgeable) ? VERIFIED.AI : VERIFIED.RULE,
    }));
  }

  // Member checks a super admin switched off (AI checklist, SYSTEM_5 phase B): not run — never a pass.
  if (memberVerifyResult.turnedOff?.length) {
    lines.push(line({ decision: 'Member checks turned off', result: 'Not run', status: 'not_checked', why: memberVerifyResult.turnedOff.map((t) => `${t.code}: ${t.note}`).join('; '), verified: VERIFIED.RULE }));
  }

  // Flags from the member check: bank details that differ from IAS (warning, also on a held case), benefit eligibility
  // (rule, verified member only), and the policy contract exclusion (AI) with the person's
  // decision — a match holds the case at member review until a person decides (SYSTEM_5 contract exclusion).
  for (const flag of flags || []) {
    // Bank details differ from IAS (SYSTEM_5 bank check): a warning only — the IAS claim pays to the IAS account, so it is
    // not a review point and never blocks STP.
    if (flag.code === 'member:bank') {
      lines.push(line({ decision: 'Bank details', result: 'Differ from IAS', status: 'issue', why: flag.reason, verified: VERIFIED.CROSS_CHECK, brief: 'A warning only: the IAS claim pays to the IAS account.' }));
      continue;
    }
    // The bank is not in ULINK's list of account number lengths: not checked, never a pass, never a review point.
    if (flag.code === 'member:bank_number') {
      lines.push(line({ decision: 'Account number length', result: 'Not checked', status: 'not_checked', why: flag.reason, verified: VERIFIED.RULE }));
      continue;
    }
    const byAi = flag.confidence != null;
    const exclusion = flag.code === 'POSSIBLE_EXCLUSION';
    // An exclusion shows the clause's own words and what in the claim matched, so a reviewer can judge it.
    const clauseText = exclusion ? flag.clauseText || CLAUSE_TEXT[flag.clauseRef] : null;
    // The person's answer: does not apply (the AI was wrong) or let go on (an exception). None on a case checked before
    // the match held the case (then it was a warning for JD3).
    const decided = exclusion ? accepted.find((a) => a.item === 'member:contract_exclusion') : null;
    const notApplying = decided?.wrongStep === 'check';
    lines.push(line({
      decision: exclusion ? 'Policy contract exclusion' : 'Benefit eligibility',
      result: !exclusion ? flag.code
        : notApplying ? 'Does not apply (a person checked)'
          : decided ? 'Let go on by a person'
            : `Possible contract exclusion${flag.clauseRef ? ` (clause ${flag.clauseRef})` : ''}`,
      status: notApplying ? 'ok' : 'issue',
      why: exclusion
        ? [
          clauseText ? `Clause ${flag.clauseRef}: "${clauseText.replace(/\.$/, '')}".` : `Clause ${flag.clauseRef}.`,
          flag.severity === 'cap' ? 'The clause limits the amount.' : null,
          flag.reason ? `AI: ${flag.reason}` : null,
          decided ? `${decided.by}: ${decided.acceptedReason}.${notApplying ? '' : ' The claim needs approval (never STP).'}` : 'A warning for JD3.',
        ].filter(Boolean).join(' ')
        : flag.reason || flag.desc || null,
      confidence: formatConfidence(flag.confidence),
      verified: byAi ? VERIFIED.AI : VERIFIED.RULE,
      // A person already decided: nothing left to review (a let-through is kept from STP by claim preparation).
      review: exclusion
        ? (decided ? null : { ...REVIEW.RULE_HOLD, mightBeWrong: ['AI judgment'], check: `Read clause ${flag.clauseRef} and decide whether it applies to this claim.` })
        : byAi ? { ...REVIEW.RULE_HOLD, mightBeWrong: ['AI judgment'] } : REVIEW.RULE_HOLD,
      // Short form for "why the case went this way": the AI's reason, else the start of the clause.
      brief: exclusion
        ? `${flag.reason || (clauseText ? `"${clauseText.length > 110 ? `${clauseText.slice(0, 110).trimEnd()}…` : clauseText}"` : `Clause ${flag.clauseRef}.`)} ${notApplying ? 'A person found that it does not apply.' : decided ? 'A person let it go on.' : 'A warning for JD3.'}`
        : null,
    }));
  }
  return lines;
}

// The reviewer checklist (SYSTEM_4 E4-29): the open lines a person added, apart from the system checklist (area
// "reviewer") — one line, a review point while any is open. Read from the check result's PERSON_REQUEST copy.
function reviewerLines(documentCheckResult) {
  const item = (documentCheckResult?.checklist || []).find((c) => c.code === 'PERSON_REQUEST');
  if (!item) return [];
  return [line({
    decision: 'Reviewer checklist', result: `${item.requests.length} open`, status: 'issue', why: item.note, verified: VERIFIED.ASKED, review: REVIEW.REQUESTED,
  })];
}

function documentLines(documentCheckResult) {
  if (!documentCheckResult) return [];
  const { checklist = [], details = [] } = documentCheckResult;
  const reasonFor = (code) => PLAIN_DOCUMENT_REASONS[code] || details.find((d) => d.code === code && d.reason)?.reason;

  const lines = [];
  // The 20-odd mandatory-field checks collapse into one line: only the missing ones matter to a reviewer.
  const mandatory = checklist.filter((item) => item.code === 'MISSING_MANDATORY_FIELD');
  if (mandatory.length) {
    const missing = mandatory.filter((item) => item.passed === false).map((item) => item.label);
    lines.push(line({
      decision: 'Mandatory fields',
      result: missing.length ? `${missing.length} missing` : 'All present',
      status: missing.length ? 'issue' : 'ok',
      why: missing.length ? `Not found in the submitted documents: ${missing.join('; ')}.` : `All ${mandatory.length} required fields were found.`,
      verified: VERIFIED.RULE,
      review: missing.length ? REVIEW.MISSING : null,
    }));
  }

  // Passed checks with nothing to explain, and checks with nothing to compare, each collapse into one line.
  const quietlyPassed = [];
  const notChecked = [];
  for (const item of checklist) {
    if (item.code === 'MISSING_MANDATORY_FIELD') continue;
    if (item.code === 'VITAMIN_OR_SUPPLEMENT') {
      lines.push(vitaminLine(item));
      continue;
    }
    if (item.code === 'PERSON_REQUEST') continue; // the reviewer checklist — its own area (reviewerLines)
    if (item.code === 'DOCUMENT_LIST') {
      // Documents found: information only — never a review point (document-checking/checklist.js documentListCheck).
      lines.push(line({ decision: 'Documents found', result: 'Info', status: 'ok', why: item.note, verified: VERIFIED.AI }));
      continue;
    }
    if (item.code === 'REPLY_DIFFERENCES') {
      const open = item.passed === true && item.confidence === 0;
      lines.push(line({ decision: item.label, result: open ? 'Different' : 'Decided by a person', status: 'ok', why: item.note, verified: open ? VERIFIED.AI : VERIFIED.PERSON, review: open ? REVIEW.DATA_MISMATCH : null }));
      continue;
    }
    if (item.code === 'DOCUMENT_DATES') {
      // Medical documents dated (document-checking/checklist.js documentDatesCheck): one without a date is a review point,
      // never an issue — a person confirms it is really undated, then asks the customer (reviewer checklist).
      lines.push(line({
        decision: 'Medical documents dated',
        result: item.undated.length ? `${item.undated.length} without a date` : 'All dated',
        status: 'ok',
        why: item.note,
        verified: VERIFIED.AI,
        review: item.undated.length ? REVIEW.MISSING : null,
      }));
      continue;
    }
    if (item.code === 'BENEFIT_TYPE') {
      // Benefit type: information only, a rule on the AI's documents found (document-checking/checklist.js
      // benefitTypeCheck) — so as sure as the AI's reading of those pages.
      const { code, desc, treatment } = item.benefitType;
      lines.push(line({ decision: 'Benefit type', result: `${code} ${desc}${treatment ? ` (${treatment})` : ''}`, status: 'ok', why: item.note, verified: VERIFIED.AI }));
      continue;
    }
    if (item.code === 'VALUE_FORMAT') {
      lines.push(formatLine(item));
      continue;
    }
    if (item.code === 'FIELDS_READ') {
      lines.push(fieldsReadLine(item));
      continue;
    }
    const decision = DOCUMENT_DECISIONS[item.code] || item.label;
    // Switched off on the AI checklist page (SYSTEM_5 phase B): not run, never a pass, with who, when and why.
    if (item.turnedOff) {
      lines.push(line({ decision, result: 'Turned off', status: 'not_checked', why: item.note, verified: VERIFIED.RULE }));
      continue;
    }
    if (item.passed === null || item.passed === undefined) {
      notChecked.push(decision);
      continue;
    }
    const failed = item.passed === false;
    if (!failed && !item.note && item.confidence == null) {
      quietlyPassed.push(item.reason ? `${decision} (${item.reason.replace(/\.$/, '')})` : decision);
      continue;
    }
    lines.push(line({
      decision,
      result: failed ? 'Issue' : 'OK',
      status: failed ? 'issue' : 'ok',
      why: failed && !item.labFollowUp ? reasonFor(item.code) || item.note : item.note,
      confidence: formatConfidence(item.confidence),
      verified: item.corrected ? VERIFIED.PERSON
        : CROSS_CHECKED_DOCUMENT_CODES.has(item.code) ? VERIFIED.CROSS_CHECK
          : item.confidence != null ? VERIFIED.AI : VERIFIED.RULE,
      review: failed ? (item.labFollowUp ? REVIEW.LATER_TEST : DOCUMENT_REVIEW[item.code] || REVIEW.DATA_MISMATCH) : lowConfidenceReview(item.confidence),
    }));
  }
  if (quietlyPassed.length) {
    lines.push(line({ decision: 'Other document checks', result: 'OK', status: 'ok', why: `Passed: ${quietlyPassed.join('; ')}.`, verified: VERIFIED.RULE }));
  }
  if (notChecked.length) {
    lines.push(line({
      decision: 'Not checked',
      result: 'Nothing to compare',
      status: 'not_checked',
      why: `No value in the submitted documents to compare for: ${notChecked.join('; ')}.`,
      verified: VERIFIED.RULE,
    }));
  }
  return lines;
}

// Vitamins / supplements on the vouchers (SYSTEM_4 E4-10, document-checking/checklist.js vitaminCheck). Found: a
// review point while the switch "vitamins / supplements: a person approves" is on (off: shown, nothing to do). The AI
// couldn't tell: "AI unsure", so the switches for unsure points apply.
function vitaminLine(item) {
  const blocks = lastReadSettings().vitaminsBlockStp;
  if (item.passed === false) {
    return line({
      decision: 'Vitamins / supplements',
      code: item.code,
      result: 'Found',
      status: blocks ? 'issue' : 'ok',
      why: `${item.note}${blocks ? ' A person approves this claim; it does not go STP.' : ''}`,
      verified: VERIFIED.AI,
      review: blocks ? REVIEW.VITAMINS : null,
    });
  }
  if (item.passed === null) {
    return line({ decision: 'Vitamins / supplements', result: "Couldn't tell", status: 'ok', why: item.note, verified: VERIFIED.AI, review: REVIEW.AI_UNSURE });
  }
  return line({ decision: 'Vitamins / supplements', result: 'None', status: 'ok', why: 'No vitamins or supplements on the vouchers.', verified: VERIFIED.AI });
}

// Format checks on the values the AI read (SYSTEM_4 E4-08, document-checking/checklist.js formatCheck). A value that
// fails is most likely misread: "AI unsure", so the switches for unsure points apply — never an issue.
function formatLine(item) {
  if (item.problems?.length) {
    return line({ decision: 'Values read look valid', result: 'Check values', status: 'ok', why: item.note, verified: VERIFIED.RULE, review: REVIEW.AI_UNSURE });
  }
  return line({ decision: 'Values read look valid', result: 'OK', status: 'ok', why: item.reason, verified: VERIFIED.RULE });
}

// What reviewers corrected (SYSTEM_4 E4-12, modules/ai-feedback/corrections.js): the AI's value, the corrected one, who
// and why — one line, so the case page, team emails and the IAS remark all show it. Never a review point.
function correctionLines(extractedFields) {
  const corrections = extractedFields?.corrections || [];
  // Vouchers a person removed or put back (UAT 17/11, corrections.js applyCorrection): a removed one is left out of every
  // check and of the IAS claim. The history keeps a put back too.
  const moves = (extractedFields?.invoices?.moves || [])
    .map((m) => `voucher ${m.voucher + 1} (${m.text}) ${m.action} by ${m.by} — ${String(m.reason).replace(/\.$/, '')}`);
  const removedLine = moves.length ? [line({
    decision: 'Vouchers removed by a person',
    result: `${(extractedFields.invoices.removed || []).length} removed`,
    status: 'ok',
    why: `A removed voucher is not part of this claim, so it is not checked and not sent to IAS: ${moves.join('; ')}.`,
    verified: VERIFIED.PERSON,
  })] : [];
  if (!corrections.length) return removedLine;
  return [...removedLine, line({
    decision: 'Corrected by a person',
    result: `${corrections.length} correction${corrections.length > 1 ? 's' : ''}`,
    status: 'ok',
    why: corrections.map(correctionText).join('; ') + '.',
    verified: VERIFIED.PERSON,
  })];
}

// How sure the AI was of the key values it read (SYSTEM_4 E3b, document-checking/checklist.js fieldsReadCheck). Values at
// or below the threshold: "AI unsure", with each value's reason and page so the reviewer knows where to look — except a
// value a check already reports (reportedBy: that check's own line says it), so one doubt is one review point.
function fieldsReadLine(item) {
  const unsure = (item.fields || []).filter((f) => !f.reportedBy && isLowConfidence(f.confidence));
  if (unsure.length) {
    const list = unsure.map((f) => `${f.label} "${f.value ?? '—'}" ${Math.round(f.confidence * 100)}%${f.reason ? ` (${f.reason})` : ''}${f.page ? `, ${f.page}` : ''}`);
    return line({
      decision: 'Values read',
      result: `${unsure.length} unsure`,
      status: 'ok',
      why: `The AI was unsure of: ${list.join('; ')}. Check them against the document.`,
      confidence: formatConfidence(item.confidence),
      verified: VERIFIED.AI,
      review: REVIEW.AI_UNSURE,
    });
  }
  return line({ decision: 'Values read', result: 'OK', status: 'ok', why: item.reason, confidence: formatConfidence(item.confidence), verified: VERIFIED.AI });
}

// STP rules (stpEligibility.js): reasons when blocked, else each benefit type's total against its limit.
// Cases prepared before the rules (2026-09-29) stored only { total, limit, currency }.
function stpWhy(stp, isStp) {
  if (!stp) return null;
  const rulesFor = stp.source ? ` (${stp.source === 'API' ? 'API' : 'email'} case rules)` : '';
  if (stp.reasons) {
    // notes: facts the reader must see, STP or not (a diagnosis taken from the doctor's note).
    const notes = stp.notes?.length ? ` ${stp.notes.join(' ')}` : '';
    if (stp.reasons.length > 0) return stp.reasons.join(' ') + notes + rulesFor;
    return stp.benefits.map((b) => `${b.benefitType} ${amount(b.total)} ${stp.currency} ≤ limit ${amount(b.limit)}`).join('; ') + notes + rulesFor;
  }
  return stp.limit == null ? `No STP limit is configured for this claim type${stp.currency ? ` in ${stp.currency}` : ''}, so it is not STP.`
    : `Claimed ${amount(stp.total)} ${stp.currency || ''} ${isStp ? '≤' : '>'} limit ${amount(stp.limit)}`.replace(/\s+/g, ' ').trim();
}

// A person's choice over the AI's: "AI: OP/GP → OP/SP." (STP-PROD_Fix 07/12 item 3). Nothing when they are the same, or
// for a claim prepared before the AI's pick was kept (undefined).
const beforeAfter = (before, after) => (before === undefined || before === after ? null : `AI: ${before} → ${after}.`);
const benefitText = (pick) => (pick?.benefitType ? `${pick.benefitType}/${pick.benefitHead ?? '-'}` : 'None');
const rejectionText = (r) => (r?.vitamin_exclude_amount != null ? `${Number(r.vitamin_exclude_amount).toLocaleString('en-US')} MMK` : 'None');

function preparationLines(claimPrepMeta, isStp) {
  const lines = [];
  const diagnosis = claimPrepMeta?.diagnosis;
  if (diagnosis) {
    const code = diagnosis.pick ? `${diagnosis.pick.diagCode} ${diagnosis.pick.diagDesc || ''}`.trim() : 'None';
    // A Burmese diagnosis is translated before the search — the reviewer should see what the AI read it as.
    const translated = diagnosis.translation
      ? `Translated from Burmese as: "${diagnosis.text}"${diagnosis.translation.note ? ` (${diagnosis.translation.note})` : ''}.`
      : null;
    // The claim form clearly gives a code of another category than the note's: a person confirms (preparationReview.js).
    const otherFormPick = diagnosis.fromMedicalRecord?.otherFormPick;
    // What the AI read on the doctor's note (UAT AYA-CL-26035164), next to the claim form's diagnosis: the reviewer sees it
    // without opening every page.
    const doctorNote = diagnosis.doctorNote ? `Doctor's note says: "${diagnosis.doctorNote}" (AI reading of the note; make sure that it is right).` : null;
    // A person chose the code (API_PREPARATION_REVIEW): no longer the AI's guess.
    if (diagnosis.chosen) {
      lines.push(line({
        decision: 'Diagnosis code',
        result: code,
        status: 'ok',
        why: [beforeAfter(diagnosis.aiPick === undefined ? undefined : diagnosis.aiPick?.diagCode ?? 'None', diagnosis.pick?.diagCode ?? 'None'), `Chosen by ${diagnosis.chosen.by}: ${diagnosis.chosen.comment}`, translated, doctorNote].filter(Boolean).join(' '),
        verified: VERIFIED.PERSON,
      }));
    } else if (diagnosis.rule?.set) {
      // Set from the claim's benefit by a ULINK rule (diagnosisRules.js): decided, no AI.
      lines.push(line({ decision: 'Diagnosis code', result: code, status: 'ok', why: diagnosis.reason, verified: VERIFIED.RULE }));
    } else lines.push(line({
      decision: 'Diagnosis code',
      result: diagnosis.defaulted ? `${code} (default)` : code,
      status: diagnosis.defaulted ? 'issue' : 'ok',
      why: [
        translated,
        // source: the illness, then the treatment, on its own line; only the illness was searched.
        diagnosis.fromMedicalRecord && `Code from the doctor's note (searched as "${diagnosis.fromMedicalRecord.searchedAs}"). The claim form's illness is "${(diagnosis.source || '').split('\n')[0].trim()}".`,
        otherFormPick && `The claim form gives another code, ${otherFormPick.diagCode} ${otherFormPick.diagDesc || ''}: read the note and choose the code.`,
        diagnosis.defaulted
          ? ['No confident match for the diagnosis text, so the default code was used.', diagnosis.reason && `AI: ${diagnosis.reason}`].filter(Boolean).join(' ')
          : diagnosis.reason,
        doctorNote,
      ].filter(Boolean).join(' ') || null,
      confidence: formatConfidence(diagnosis.confidence),
      verified: diagnosis.translation ? `${VERIFIED.AI}, AI translated` : VERIFIED.AI,
      review: diagnosis.defaulted || otherFormPick || diagnosis.noteNotOnPage ? REVIEW.AI_UNSURE : lowConfidenceReview(diagnosis.confidence),
    }));
  }

  (claimPrepMeta?.lines || []).forEach((benefit, i) => {
    const picked = benefit.pick ? `${benefit.pick.benefitType}/${benefit.pick.benefitHead}` : 'None';
    // A person chose it (API_PREPARATION_REVIEW): no longer the AI's guess.
    if (benefit.chosen) {
      lines.push(line({
        decision: `Benefit (voucher ${i + 1}${benefit.voucherType ? `, ${benefit.voucherType}` : ''})`,
        result: picked,
        status: 'ok',
        why: [beforeAfter(benefit.aiPick === undefined ? undefined : benefitText(benefit.aiPick), benefitText(benefit.pick)), `Chosen by ${benefit.chosen.by}: ${benefit.chosen.comment}`].filter(Boolean).join(' '),
        verified: VERIFIED.PERSON,
      }));
    } else {
      lines.push(line({
        decision: `Benefit (voucher ${i + 1}${benefit.voucherType ? `, ${benefit.voucherType}` : ''})`,
        result: picked,
        status: benefit.pick ? 'ok' : 'issue',
        why: benefit.pick ? benefit.reason
          : ['No benefit could be picked with enough confidence.', benefit.reason && `AI: ${benefit.reason}`].filter(Boolean).join(' '),
        confidence: formatConfidence(benefit.confidence),
        verified: VERIFIED.AI,
        review: benefit.pick ? lowConfidenceReview(benefit.confidence) : REVIEW.AI_UNSURE,
      }));
    }
    // A person set this voucher's manual rejection (vitamins / supplements) at the preparation stop.
    const vitamin = benefit.vitamin;
    if (vitamin?.chosen) {
      lines.push(line({
        decision: `Manual rejection (voucher ${i + 1})`,
        result: rejectionText(vitamin.rejection),
        status: 'ok',
        why: [beforeAfter(vitamin.ai === undefined ? undefined : rejectionText(vitamin.ai), rejectionText(vitamin.rejection)), `Chosen by ${vitamin.chosen.by}: ${vitamin.chosen.comment}`, vitamin.rejection && `Remark: ${vitamin.rejection.vitamin_remark}`].filter(Boolean).join(' '),
        verified: VERIFIED.PERSON,
      }));
    }
  });

  // The second balance check, just before the claim (SYSTEM_5 member balance phase D).
  lines.push(...balanceLines('Balance before the claim', claimPrepMeta?.balance));

  if (isStp === true || isStp === false) {
    const stp = claimPrepMeta?.stp;
    lines.push(line({
      decision: 'STP',
      result: isStp ? 'Yes' : 'No',
      status: 'ok',
      why: stpWhy(stp, isStp),
      verified: VERIFIED.RULE,
    }));
  }
  return lines;
}

/**
 * Builds the explanation trail for one case.
 * overrides: checks a person overrode ([{ area, at, note }], modules/case-override overridesFromEvents).
 * Returns { lines, reviewPoints, needsReview }; each line is
 * { decision, result, status: ok|issue|not_checked, why, confidence, verified, review: { reason, mightBeWrong, check } | null }.
 */
function buildAssessmentSummary(fields = {}, { overrides = [] } = {}) {
  // area: which check a line came from. A manual override of that check (modules/case-override,
  // overrides = [{ area, at, note }]) marks its lines and points as handled by a person — they stay
  // visible (the AI's finding is part of the record) but no longer count as open.
  const overrideFor = (area) => overrides.find((o) => o.area === area) || null;
  const withArea = (area, lines) => lines.map((l) => {
    const overridden = l.review ? overrideFor(area) : null;
    return overridden ? { ...l, area, overridden: { at: overridden.at, note: overridden.note } } : { ...l, area };
  });
  const lines = [
    ...withArea('member', memberLines(fields.memberVerifyResult)),
    ...withArea('documents', documentLines(fields.documentCheckResult)),
    ...withArea('reviewer', reviewerLines(fields.documentCheckResult)),
    ...withArea('corrections', correctionLines(fields.extractedFields)),
    ...withArea('claim', preparationLines(fields.claimPrepMeta, fields.isStp)),
  ];
  const reviewPoints = lines
    .filter((l) => l.review)
    .map((l) => ({ decision: l.decision, area: l.area, ...l.review, ...(l.overridden ? { overridden: l.overridden } : {}) }));
  const open = reviewPoints.filter((p) => !p.overridden);

  // An automatically approved claim that still has open points is exactly what a reviewer should see first.
  if (fields.isStp === true && open.length) {
    reviewPoints.unshift({
      decision: 'STP',
      area: 'claim',
      reason: 'STP with open review points',
      mightBeWrong: ['AI judgment'],
      check: 'This claim went straight through; confirm the points below were right.',
    });
  }
  // journey: the case's path with the reason at each stage (journey.js) — shown first, in the console and emails.
  return { lines, reviewPoints, needsReview: reviewPoints.some((p) => !p.overridden), journey: buildCaseJourney(fields, lines) };
}

// Plain text for emails and logs. Review points first — what a reader should check before anything else.
function assessmentSummaryText(summary) {
  const journey = summary.journey?.length ? `Why the case went this way:\n${caseJourneyText(summary.journey)}\n\n` : '';
  if (!summary.lines.length) return `${journey}No assessment yet.`;
  const next = summary.reviewPoints.length
    ? `Next review points:\n${summary.reviewPoints
      .map((p, i) => `${i + 1}. ${p.decision} — ${p.overridden ? `already handled — ${p.overridden.note}` : p.check}`)
      .join('\n')}`
    : 'No review points.';
  const body = summary.lines.map((l, i) => {
    const how = [l.verified, l.confidence != null ? `confidence ${l.confidence}` : null].filter(Boolean).join(', ');
    const review = l.review
      ? `\n   Review: ${l.review.reason}${l.review.mightBeWrong.length ? ` (might be wrong: ${l.review.mightBeWrong.join(', ')})` : ''}`
        + (l.overridden ? `\n   Overridden: ${l.overridden.note}` : '')
      : '';
    return `${i + 1}. ${l.decision}: ${l.result}\n   Why: ${l.why}\n   How: ${how}${review}`;
  }).join('\n');
  return `${journey}${next}\n\nDecisions:\n${body}`;
}

module.exports = { buildAssessmentSummary, assessmentSummaryText, isLowConfidence };
