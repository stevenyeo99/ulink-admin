// Email draft (SYSTEM_4 E4-29): the customer missing-documents email as it would read now — the approved template with
// the open system checklist items (the AI and the rules) and the reviewer checklist lines — for staff to copy and send
// themselves. Never sent by the system (API cases: owner's rule; email cases: until ULINK answers Q23).

const { CaseEvent, ApiCaseStep } = require('../../db/models');
const { overridesFromEvents } = require('../case-override/override');
const { missingDocumentItems } = require('../document-checking/service');
const { ISSUES, issueForFlag } = require('../document-checking/checklist');
const { render } = require('../email-sender/templates');
const { openRequests } = require('./requests');

// The customer's line of a checklist item a person marks OK: its issue, or a mandatory field's own line.
const MANDATORY = 'MISSING_MANDATORY_FIELD:';
const issueOf = (item) => (item.startsWith(MANDATORY) ? issueForFlag({ code: 'MISSING_MANDATORY_FIELD', field: item.slice(MANDATORY.length) }) : ISSUES[item]);

// The open system items: the check's missing items, none once it passed or a person overrode the document check
// (the same rule the assessment uses for overridden lines). markedOk: the items a person is marking OK on the review page,
// not saved yet: the draft leaves them out at once (owner, 2026-12-15), as the next check will.
function systemItems(result, overrides, markedOk = []) {
  if (!result || result.passed || overrides.some((o) => o.area === 'documents')) return [];
  const left = new Set(markedOk.map(issueOf));
  return missingDocumentItems(result).filter((issue) => !left.has(issue));
}

/**
 * { system, reviewer, text } for a case. reviewerLines: the lines being edited (null = the open ones saved). markedOk: the
 * checklist items being marked OK (systemItems).
 * text: the email body, or null when there is nothing to ask for.
 */
async function emailDraft(caseRecord, reviewerLines = null, markedOk = []) {
  // API: only the latest document check is needed (asked again as the reviewer types), not every step.
  const documentCheckResult = caseRecord.source === 'API'
    ? (await ApiCaseStep.findOne({ where: { caseId: caseRecord.id, job: 'api-document-checking', status: 'DONE' }, order: [['createdAt', 'DESC']] }))?.output?.documentCheckResult
    : caseRecord.documentCheckResult;
  const overrides = overridesFromEvents(await CaseEvent.findAll({ where: { caseId: caseRecord.id, reasonCode: 'MANUAL_OVERRIDE' } }));
  const system = systemItems(documentCheckResult, overrides, markedOk);
  const reviewer = reviewerLines ?? (await openRequests(caseRecord.id)).map((r) => r.text);
  const items = [...system, ...reviewer];
  return { system, reviewer, text: items.length ? render('MISSING_DOCUMENTS', { issues: items }).bodyText : null };
}

module.exports = { emailDraft, systemItems };
