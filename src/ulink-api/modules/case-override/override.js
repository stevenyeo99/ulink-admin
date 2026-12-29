// Manual override: a reviewer lets a case past a check the AI flagged wrongly — the document check
// or the member check — with a reason, recorded against their login. Only the case status moves;
// every job after it runs exactly as it would have if the check had passed.
//
// Why only these: they are the checks that can stop a case where the AI may simply be wrong
// (a misread document, a name/number read differently from IAS). An API case with missing
// documents doesn't stop — it's already revised in IAS with a suspense — unless the switch "hold the
// missing-documents email when the AI is unsure" held it for review (API_DOCUMENTS_REVIEW). A passed document check
// the AI was unsure about (DOCUMENTS_UNSURE / API_DOCUMENTS_UNSURE, SYSTEM_4 E4-09) is confirmed the same way.

// Where each overridable status goes: the status the check itself would have set on a pass.
const OVERRIDE_TARGETS = {
  INCOMPLETE: 'MEMBER_VERIFIED', // email: document check is the last check → straight to "checks passed"
  MEMBER_REVIEW_REQUIRED: 'READY_FOR_DOCUMENT_CHECKING', // email: member check → document check next
  API_MEMBER_REVIEW_REQUIRED: 'API_READY_FOR_DOCUMENT_CHECKING', // API: member check → document check next
  DOCUMENTS_REVIEW: 'MEMBER_VERIFIED', // email: held document check → "checks passed", no customer email
  API_DOCUMENTS_REVIEW: 'API_DOCUMENTS_VERIFIED', // API: held document check → revision with documents complete
  DOCUMENTS_UNSURE: 'MEMBER_VERIFIED', // email: passed but the AI unsure, a person confirmed → "checks passed"
  API_DOCUMENTS_UNSURE: 'API_DOCUMENTS_VERIFIED', // API: same → revision with documents complete
  // API: the member replied without files to a suspended claim, and a person finds the reply enough (owner, 2026-12-21)
  // → revision without suspense. Only after a suspended claim: see overrideCheck.
  API_REQUEST_REVIEW: 'API_DOCUMENTS_VERIFIED',
  // API: waiting for the customer, and nothing is needed from them any more (owner, 2026-12-29), as INCOMPLETE above
  // → revision without suspense.
  API_CLAIM_SUSPENDED: 'API_DOCUMENTS_VERIFIED',
};

// Which check an override of each status skips — matches the assessment summary's `area`, so the
// points that check raised count as dealt with afterwards.
const OVERRIDE_AREAS = {
  INCOMPLETE: 'documents',
  MEMBER_REVIEW_REQUIRED: 'member',
  API_MEMBER_REVIEW_REQUIRED: 'member',
  DOCUMENTS_REVIEW: 'documents',
  API_DOCUMENTS_REVIEW: 'documents',
  DOCUMENTS_UNSURE: 'documents',
  API_DOCUMENTS_UNSURE: 'documents',
  API_REQUEST_REVIEW: 'documents',
  API_CLAIM_SUSPENDED: 'documents',
};

// Why the reviewer thinks the check was wrong — one click, and the start of the AI accuracy data.
const OVERRIDE_FINDINGS = {
  // Confirming a passed check the AI was unsure about (DOCUMENTS_UNSURE): the AI read it right.
  AI_CORRECT: "Checked: the AI's reading is right",
  AI_MISREAD: 'The AI misread the documents',
  CUSTOMER_CONFIRMED: "The customer's details were confirmed",
  IAS_OUTDATED: 'The IAS record is out of date',
  OTHER: 'Other (see reason)',
};

// A passed check the AI was unsure about (SYSTEM_4 E4-09) — the person confirms rather than overrides.
const UNSURE_PASS_STATUSES = ['DOCUMENTS_UNSURE', 'API_DOCUMENTS_UNSURE'];

// The findings a reviewer can pick at this status: "the AI's reading is right" only when confirming an unsure pass;
// everywhere else the check stopped the case, so a finding says why it was wrong.
function findingsFor(status) {
  const { AI_CORRECT, ...wrong } = OVERRIDE_FINDINGS;
  return UNSURE_PASS_STATUSES.includes(status) ? { AI_CORRECT, ...wrong } : wrong;
}

/**
 * Whether a case at this status, with these results, can be overridden.
 *   fields: the case fields (Case row / apiCaseView) — the member check result is read from them.
 * Returns { allowed: true, target } or { allowed: false, reason } (reason null = not an overridable status).
 */
function overrideCheck(status, fields = {}) {
  const target = OVERRIDE_TARGETS[status];
  if (!target) return { allowed: false, reason: null };
  // Claim preparation builds the IAS claim from the member's IAS record — with no member found
  // there is nothing to build it from, so letting it through would only fail later.
  if (fields.memberVerifyResult?.reasonCode === 'MEMBER_NOT_FOUND') {
    return { allowed: false, reason: 'The member was not found in IAS, so there is no IAS record to build the claim from. Fix it in IAS first; the member check then passes by itself.' };
  }
  // Only a Thailand zone plan in IAS: no plan to build the claim with either.
  if (fields.memberVerifyResult?.reasonCode === 'THAILAND_PLAN_ONLY') {
    return { allowed: false, reason: 'IAS has only a Thailand zone plan for this member, so there is no plan to build the claim with. Add the right plan in IAS first; the member check then passes by itself.' };
  }
  // A held request with no documents at all (no console images) has nothing to pass: only the release.
  if (status === 'API_REQUEST_REVIEW' && fields.heldRequest?.releaseTo !== 'API_CLAIM_SUSPENDED') {
    return { allowed: false, reason: 'The case has no documents yet, so there is nothing to pass. Send the request to the customer.' };
  }
  return { allowed: true, target };
}

/**
 * The overrides recorded in a case's history (CaseEvent rows, reasonCode MANUAL_OVERRIDE) as the
 * assessment summary reads them: [{ area, at, note }]. note is the event's own text — "Overridden by
 * Ulink (ulink) — <why the check was wrong>: <reason>" — without the list of waived points.
 */
function overridesFromEvents(events = []) {
  return events
    .filter((e) => e.reasonCode === 'MANUAL_OVERRIDE' && OVERRIDE_AREAS[e.prevStatus])
    .map((e) => ({
      area: OVERRIDE_AREAS[e.prevStatus],
      at: e.createdAt,
      note: String(e.message || '').split(' (waived: ')[0],
    }));
}

module.exports = { OVERRIDE_TARGETS, OVERRIDE_AREAS, OVERRIDE_FINDINGS, findingsFor, overrideCheck, overridesFromEvents };
