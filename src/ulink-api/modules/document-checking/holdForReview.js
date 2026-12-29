const { isLowConfidence } = require('../assessment-summary/summary');
const { failLabel } = require('./resultLabels');
const { photoDoubt } = require('./checklist');

// Every further-documents request waits for a person (owner, 2026-12-14, FRESHDESK_NOTES_PLAN.md Phase 2): a failed
// document check never emails the customer on its own. A person checks, then sends the request (the release) or
// overrides the check. Was only the findings the AI was unsure about, behind the switch holdUnsureMissingDocsEmail.
// Two decimals, as a person reads it (0.9485436893203884 → 0.95; 0.3 stays 0.3).
const shown = (confidence) => Number(Number(confidence).toFixed(2)); // a stored string ("0.4") too

// An amount mismatch or a refund slip (owner 2026-11-12, UAT AYA-CL-26034500): a person revises each line amount,
// overrides the check or asks the customer. Never a claim revise or a customer email on its own.
const ALWAYS_HOLD = new Set(['VOUCHER_AMOUNT_MISMATCH']);
// Only the amount check failed (owner 2026-11-12): an API case goes on to claim preparation, which stops for a person
// before the claim revise (api-claim-preparation) — the amounts and the preparation are decided on one page.
// The findings that failed the check are its details (one per issue); information lines (vitamins) do not count. A
// reviewer's open request line is a finding too.
const amountOnly = (result) => {
  const codes = (result?.details || []).map((detail) => detail.code);
  const request = (result?.checklist || []).some((item) => item.code === 'PERSON_REQUEST' && item.passed === false);
  return result?.passed === false && !request && codes.length > 0 && codes.length === (result.issues || []).length
    && codes.every((code) => ALWAYS_HOLD.has(code));
};

// What a person decides before the case goes on, whatever the switch: the customer's new documents differ from the claim,
// or the medical record date does not agree with the photo of its page.
const personPoints = (documentCheckResult) => (documentCheckResult?.checklist || []).flatMap((item) => {
  if (item.code === 'REPLY_DIFFERENCES') return item.passed === true && item.confidence === 0 ? [item.note] : [];
  if (item.code === 'FIELDS_READ') return item.fields.filter((f) => !f.reportedBy && photoDoubt(f)).map((f) => `${f.label}: ${f.reason}`);
  return [];
});
const personDecides = (documentCheckResult) => personPoints(documentCheckResult).length > 0;

// The failed findings of a failed check, as the person reads them: why the request waits. With the other points to decide.
function heldDocumentPoints(documentCheckResult) {
  if (documentCheckResult?.passed !== false) return [];
  // The findings are the check's details (one per issue). Information lines (vitamins) are no finding; with no details
  // (an older result), every failed line counts.
  const findings = new Set((documentCheckResult.details || []).map((detail) => detail.code));
  const points = (documentCheckResult.checklist || [])
    .filter((item) => item.passed === false && (findings.size === 0 || findings.has(item.code) || item.code === 'PERSON_REQUEST'))
    // "Not met:" — the label names the check as it passes; a label that already names the problem ("Treatment date is
    // inconsistent with …", resultLabels.js) needs none.
    .map((item) => failLabel(item) ?? `Not met: ${item.label || item.code}`);
  // A failed check always holds, even one whose findings are only in its issues.
  return [...(points.length ? points : ['Documents are missing']), ...personPoints(documentCheckResult)];
}

// Switch "documents the AI passed but wasn't sure about: a person confirms first" (settings.holdUnsureDocumentPass,
// SYSTEM_4 E4-09): the passed checklist items scored at or below the threshold — by the AI, or (E4-08) by a rule check
// that relied on a value the AI read unsurely (bank, amounts, dates, claim form: checklist.js CHECK_FIELDS), a format
// check a value failed (VALUE_FORMAT, scores 0) or an unsure value no other check reports (FIELDS_READ).
function unsurePassedPoints(documentCheckResult) {
  return (documentCheckResult?.checklist || [])
    .filter((item) => item.passed === true && isLowConfidence(item.confidence))
    .map((item) => {
      if (item.code === 'VALUE_FORMAT') return `Values read: ${item.note}`;
      if (item.code === 'REPLY_DIFFERENCES') return item.note;
      if (item.code === 'DOCUMENT_DATES') return `Medical documents without a date: ${item.note}`;
      if (item.code === 'FIELDS_READ') {
        const unsure = item.fields.filter((f) => !f.reportedBy && isLowConfidence(f.confidence))
          .map((f) => `${f.label} (${photoDoubt(f) ? f.reason : `AI confidence ${shown(f.confidence)}`})`);
        return `Values read with low confidence: ${unsure.join('; ')}`;
      }
      return `${item.label || item.code} (AI confidence ${shown(item.confidence)})`;
    });
}

module.exports = { personDecides, heldDocumentPoints, unsurePassedPoints, amountOnly };
