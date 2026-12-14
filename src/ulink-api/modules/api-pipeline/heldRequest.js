// A request to the customer that waits for a person (owner, 2026-12-14, FRESHDESK_NOTES_PLAN.md Phase 2): the API jobs
// that hold one (no console images, a reminder after a reply) tell the team with this email. The held customer email
// itself is the step's output.heldEmail; the release (POST /api/cases/:id/release-missing-documents) sends it.
function heldRequestTeamEmail(caseRecord, heldEmail, why, key) {
  return {
    taskType: 'DOCUMENTS_INCOMPLETE',
    audience: 'internal',
    payload: { caseId: caseRecord.id, claimNo: caseRecord.claimNo, issues: heldEmail.payload.issues, held: [why] },
    dedupeKey: `held|${key}`,
  };
}

module.exports = { heldRequestTeamEmail };
