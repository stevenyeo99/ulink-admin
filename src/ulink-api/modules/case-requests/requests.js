// A reviewer's own checklist lines on one case (SYSTEM_4 E4-28, owner 2026-10-16): what a person asks for that the
// predefined checklist does not cover — e.g. "Need to fill treatment date in the eye test record". This case only.
//
// Rules:
//   - The AI cannot check a free line. While a line is open, a document check that passes stops for a person
//     (DOCUMENTS_UNSURE / API_DOCUMENTS_UNSURE, whatever switch #3 says); the person's confirm there marks them done.
//   - The lines are one checklist line, PERSON_REQUEST, on the document check result — so the case page, team emails
//     and the IAS remark show them (assessment-summary). Never an issue, but the customer's missing-documents email
//     lists them after the AI's own items (owner, 2026-12-29; document-checking missingDocumentItems).
//   - Lines are added and closed one by one (E4-29): closed as done (the documents arrived), removed (no longer
//     needed) or reset; an unchanged line keeps its author and date. After every change the copy on the check result
//     is refreshed (refreshRequestLine), so the case page, emails and IAS remark never show a closed line.

const { Op } = require('sequelize');
const { Case, ApiCaseStep, CaseRequest } = require('../../db/models');

// Where a person can ask and where the case goes. The documents review statuses: the flow's waiting-for-documents
// path (API: the IAS revision with suspense). A case the AI passes surely does not stop for a person (switch #3 does).
// API_PREPARATION_REVIEW (staysAt): nothing is sent now — the lines are saved, and claim preparation counts them as
// missing documents, so the revision goes with suspense and never STP (SYSTEM_6 item 4, owner 2026-10-29).
// WAITING (owner, 2026-12-29): the case already waits for the customer, or their reply had no file. The new question
// goes out at once on the same email trail, from the case page only. Another stop: one line here.
const REQUEST_FROM = {
  DOCUMENTS_REVIEW: 'INCOMPLETE',
  DOCUMENTS_UNSURE: 'INCOMPLETE',
  API_DOCUMENTS_REVIEW: 'API_INCOMPLETE',
  API_DOCUMENTS_UNSURE: 'API_INCOMPLETE',
  API_PREPARATION_REVIEW: 'API_PREPARATION_REVIEW',
  INCOMPLETE: 'INCOMPLETE',
  API_CLAIM_SUSPENDED: 'API_INCOMPLETE',
  API_REQUEST_REVIEW: 'API_INCOMPLETE',
  API_NO_DOCUMENTS: 'API_NO_DOCUMENTS',
};
const WAITING = new Set(['INCOMPLETE', 'API_CLAIM_SUSPENDED', 'API_REQUEST_REVIEW', 'API_NO_DOCUMENTS']);
const staysAt = (status) => status === 'API_PREPARATION_REVIEW';
// Where a request takes this case (undefined: no request here). fields: the case fields (Case row / apiCaseView).
// A held request with no documents at all goes back to waiting for them: there is nothing to revise in IAS.
const requestTarget = ({ currentStatus, heldRequest }) => (currentStatus === 'API_REQUEST_REVIEW' && heldRequest?.releaseTo === 'API_NO_DOCUMENTS'
  ? 'API_NO_DOCUMENTS' : REQUEST_FROM[currentStatus]);
// The review page adds lines with its findings, and its save checks the documents again: not while the case waits.
const withFindings = (status) => Boolean(REQUEST_FROM[status]) && !WAITING.has(status);

const MAX_LINES = 10;
const MAX_CHARS = 300;
const CODE = 'PERSON_REQUEST';

// The lines from a request body, or { error }. allowEmpty: a change that only removes lines.
function validateLines(lines, { allowEmpty = false } = {}) {
  const clean = (Array.isArray(lines) ? lines : [])
    .map((l) => (typeof l === 'string' ? l.trim() : ''))
    .filter(Boolean);
  if (!clean.length && !allowEmpty) return { error: 'Write at least one line: what the customer must send or fix.' };
  if (clean.length > MAX_LINES) return { error: `At most ${MAX_LINES} lines.` };
  if (clean.some((l) => l.length > MAX_CHARS)) return { error: `Each line at most ${MAX_CHARS} characters.` };
  return { lines: [...new Set(clean)] };
}

const openRequests = (caseId, transaction) => CaseRequest.findAll({ where: { caseId, doneAt: null }, order: [['createdAt', 'ASC']], transaction });

const shownRequest = (r) => ({ id: r.id, text: r.text, by: r.createdBy, at: r.createdAt });

// The PERSON_REQUEST checklist line for the open requests, or null when there are none.
function requestLine(open) {
  if (!open.length) return null;
  const requests = open.map(shownRequest);
  return {
    code: CODE,
    label: 'Requested by a person',
    passed: false,
    requests,
    note: requests.map((r) => `${r.text} (asked by ${r.by})`).join('; '),
  };
}

// The check result with the open requests as its PERSON_REQUEST line (any earlier one replaced).
function withRequests(result, open) {
  const line = requestLine(open);
  const checklist = (result.checklist || []).filter((item) => item.code !== CODE);
  return { ...result, checklist: line ? [...checklist, line] : checklist };
}

// The open lines on a check result (its PERSON_REQUEST line), passed or not.
function requestedLines(result) {
  const line = (result?.checklist || []).find((item) => item.code === CODE);
  return line ? line.requests.map((r) => r.text) : [];
}

// The key of a request to the customer: the missing items and the lines by id, so a line closed and asked again is a new
// question, not a repeat.
const customerDedupeKey = (result) => {
  const line = (result.checklist || []).find((item) => item.code === CODE);
  return [...result.issues, ...(line ? line.requests.map((r) => r.id) : [])].sort().join('|');
};

// The open lines that hold a passed check for a person.
const requestHold = (result) => (result.passed ? requestedLines(result) : []);

// The team email's dedupe key for a request: the lines and the AI's missing items — one key wherever the email is
// built (request, email-flow check, API suspended revision), so the same list is sent once.
const requestedDedupeKey = (lines, issues) => `requested|${lines.join('|')}|${[...issues].sort().join('|')}`;

// Close open lines of a case: ids = those lines (null = every open line). as: done / removed / reset.
// Returns how many closed.
async function closeRequests(caseId, { ids = null, as, by }, transaction) {
  const where = { caseId, doneAt: null, ...(ids ? { id: { [Op.in]: ids } } : {}) };
  const [count] = await CaseRequest.update({ doneBy: by, doneAt: new Date(), closedAs: as }, { where, transaction });
  return count;
}

// A request to the customer without the lines closed since it was written, or null when nothing is left to ask.
async function withoutClosedLines(caseId, email) {
  const rows = await CaseRequest.findAll({ where: { caseId } });
  const open = new Set(rows.filter((r) => !r.doneAt).map((r) => r.text));
  const closed = new Set(rows.filter((r) => r.doneAt && !open.has(r.text)).map((r) => r.text));
  const issues = email.payload.issues.filter((issue) => !closed.has(issue));
  return issues.length ? { ...email, payload: { ...email.payload, issues } } : null;
}

// The copy of the open lines on the case's latest document check result, brought up to date. Email case: on the case
// row. API case: a document-check step that repeats the latest one with the new line (email null — nothing is sent;
// input.reviewerChecklist marks it as this copy, not a check). No heldEmail: the step that
// held a request keeps it, and its release drops the closed lines (withoutClosedLines). unasked: lines added where the
// case stays, not asked of the customer yet: the suspended revision asks for them (api-claim-revision).
async function refreshRequestLine(caseRecord, transaction, added = []) {
  const open = await openRequests(caseRecord.id, transaction);
  if (caseRecord.source !== 'API') {
    const row = await Case.findByPk(caseRecord.id, { attributes: ['id', 'documentCheckResult'], transaction });
    if (row?.documentCheckResult) await Case.update({ documentCheckResult: withRequests(row.documentCheckResult, open) }, { where: { id: caseRecord.id }, transaction });
    return;
  }
  const last = await ApiCaseStep.findOne({ where: { caseId: caseRecord.id, job: 'api-document-checking', status: 'DONE' }, order: [['createdAt', 'DESC']], transaction });
  if (!last?.output?.documentCheckResult) return;
  const documentCheckResult = withRequests(last.output.documentCheckResult, open);
  const { heldEmail: _held, unasked: before = [], ...output } = last.output;
  const unasked = [...before, ...added].filter((text) => open.some((r) => r.text === text));
  const now = new Date();
  await ApiCaseStep.create({
    caseId: caseRecord.id, job: 'api-document-checking', status: 'DONE', input: { reviewerChecklist: true },
    output: { ...output, documentCheckResult, email: null, ...(unasked.length ? { unasked } : {}) },
    startedAt: now, finishedAt: now,
  }, { transaction });
}

// For the case page: whether a request can be made now, whether the case stays where it is, and the open lines (the
// form starts from them). withFindings: the review page adds the lines with its findings.
async function requestsInfo(caseRecord) {
  const open = await openRequests(caseRecord.id);
  const status = caseRecord.currentStatus;
  // Not while the review lane checks the case again after a decision (SYSTEM_5).
  return { allowed: Boolean(REQUEST_FROM[status]) && !caseRecord.reviewPendingAt, stays: staysAt(status), withFindings: withFindings(status) && !staysAt(status), open: open.map(shownRequest) };
}

module.exports = { requestTarget, withFindings, staysAt, requestsInfo, closeRequests, refreshRequestLine, withoutClosedLines, CODE, MAX_LINES, MAX_CHARS, validateLines, openRequests, requestLine, withRequests, requestedLines, customerDedupeKey, requestHold, requestedDedupeKey };
