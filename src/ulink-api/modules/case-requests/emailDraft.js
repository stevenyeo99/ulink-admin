// Email draft (SYSTEM_4 E4-29): the customer missing-documents email as it would read now — the approved template with
// the open system checklist items (the AI and the rules) and the reviewer checklist lines (owner, 2026-12-29: both go to the
// customer, document-checking missingDocumentItems) — for staff to read before they send it, or to copy.

const { CaseEvent, ApiCaseStep } = require('../../db/models');
const { overridesFromEvents } = require('../case-override/override');
const { ISSUES, issueForFlag } = require('../document-checking/checklist');
const { render } = require('../email-sender/templates');
const { amountOnly } = require('../document-checking/holdForReview');
const { NO_DOCUMENTS_EMAIL } = require('../api-material-download/service');
const { openRequests, withRequests } = require('./requests');

// The customer's line of a checklist item a person marks OK: its issue (a comparison check's comes from issueForFlag), or a mandatory field's own line.
const MANDATORY = 'MISSING_MANDATORY_FIELD:';
const issueOf = (item) => ISSUES[item] ?? issueForFlag({ code: item.split(':')[0], field: item.slice(MANDATORY.length) });

// The open system items: the check's missing items, none once it passed or a person overrode the document check
// (the same rule the assessment uses for overridden lines). markedOk: the items a person is marking OK on the review page,
// not saved yet: the draft leaves them out at once (owner, 2026-12-15), as the next check will.
function systemItems(result, overrides, markedOk = []) {
  if (!result || result.passed || overrides.some((o) => o.area === 'documents')) return [];
  const left = new Set(markedOk.map(issueOf));
  return result.issues.filter((issue) => !left.has(issue));
}

// The overrides that still count: until the documents are checked again, when the next request asks for what that check finds.
async function currentOverrides(caseId) {
  const overrides = overridesFromEvents(await CaseEvent.findAll({ where: { caseId, reasonCode: 'MANUAL_OVERRIDE' } }));
  const lastCheck = await CaseEvent.findOne({ where: { caseId, prevStatus: ['READY_FOR_DOCUMENT_CHECKING', 'API_READY_FOR_DOCUMENT_CHECKING'] }, order: [['createdAt', 'DESC']] });
  return overrides.filter((o) => !lastCheck || new Date(o.at) > new Date(lastCheck.createdAt));
}

// The system items a case still asks the customer for: the one rule for the draft and for a person's request.
async function openSystemItems(caseRecord, result, markedOk = []) {
  const status = caseRecord.currentStatus || '';
  if (!result) return ['API_NO_DOCUMENTS', 'API_REQUEST_REVIEW'].includes(status) ? NO_DOCUMENTS_EMAIL.payload.issues : [];
  // API: an amount check that failed alone is a person's to fix (claim preparation), not the customer's,
  // unless a person already asked the customer about it.
  let open = result;
  if (status.startsWith('API_') && status !== 'API_DOCUMENTS_REVIEW' && amountOnly(withRequests(result, []))) {
    const steps = await ApiCaseStep.findAll({ where: { caseId: caseRecord.id, job: ['api-document-checking', 'case-review'], status: 'DONE' } });
    const asked = new Set(steps.map((s) => s.output?.email).filter((e) => e?.taskType === 'MISSING_DOCUMENTS').flatMap((e) => e.payload.issues));
    open = { ...result, issues: result.issues.filter((issue) => asked.has(issue)) };
  }
  return systemItems(open, await currentOverrides(caseRecord.id), markedOk);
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
  const system = await openSystemItems(caseRecord, documentCheckResult, markedOk);
  const reviewer = reviewerLines ?? (await openRequests(caseRecord.id)).map((r) => r.text);
  const items = [...system, ...reviewer];
  return { system, reviewer, text: items.length ? render('MISSING_DOCUMENTS', { issues: items }).bodyText : null };
}

module.exports = { emailDraft, systemItems, openSystemItems, currentOverrides };
