// Close case (owner, 2026-12-30): a case that ULINK finished outside the system, usually by hand in IAS, stays on the
// dashboard for ever. A person closes it with a reason. Only our record changes: nothing goes to IAS or the customer.
//
// Only a stuck case: it waits for a person or the customer, or it failed; or the pipeline did not move it for longer than
// the pipeline-stale setting (a job that fails every run leaves the case where it is); or its claim is in IAS and ULINK
// waits for the decision or the report (IN_IAS). Never a finished case, one the
// pipeline is moving, or one that waits for IAS or the console (the same rule as the Cases list's stuck cases). A closed case moves again only by Reopen: the Case model's update hook keeps every job away.
const { Op } = require('sequelize');
const { sequelize, Case, CaseEvent, JobLock } = require('../../db/models');
const { CASE_STATUSES } = require('../case-status/catalog');
const { getSettings } = require('../settings/settings');
const { OUTSIDE_WAITS } = require('../review-lane/marker');

const BLOCK_NAME = 'case-review';
const CLOSED_STATUS = { EMAIL: 'CLOSED', API: 'API_CLOSED' };
// Counted as done, but not finished here: staff can finish the claim in IAS without ULINK hearing of it (owner, 2026-12-30).
const IN_IAS = new Set(['CLAIM_CREATED', 'API_CLAIM_REVISED']);
const IN_IAS_WARNING = 'ULINK will not save the paid amount or send the settlement report for this claim.';
const CHANGED = 'The case changed while you were reviewing it. Reload the page and check again.';

const LOCK_STALE_MS = 30 * 60000; // a lock held longer: its run stopped without releasing it

const staleMinutes = (settings, source) => (source === 'API' ? settings.pipelineStaleMinutesApi : settings.pipelineStaleMinutesEmail);

/** Whether a person can close the case now: { closed, allowed, reason (why not), warning? }. settings: getSettings(). */
function closeState(caseRecord, settings, now = Date.now()) {
  const group = CASE_STATUSES[caseRecord.currentStatus]?.group;
  if (group === 'closed') return { closed: true, allowed: false, reason: 'The case is already closed.' };
  if (IN_IAS.has(caseRecord.currentStatus)) return { closed: false, allowed: true, reason: null, warning: IN_IAS_WARNING };
  if (group === 'done') return { closed: false, allowed: false, reason: 'The case is finished, so there is nothing to close.' };
  if (OUTSIDE_WAITS.has(caseRecord.currentStatus)) return { closed: false, allowed: false, reason: 'The case waits for IAS or the console, and the system checks it every run.' };
  const moving = group === 'in_progress' || Boolean(caseRecord.reviewPendingAt);
  const stale = now - new Date(caseRecord.updatedAt).getTime() > staleMinutes(settings, caseRecord.source) * 60000;
  if (moving && !stale) return { closed: false, allowed: false, reason: 'The system is still working on this case. Only a case that stopped can be closed.' };
  return { closed: false, allowed: true, reason: null };
}

// Whether a job of the case's flow runs now: it can have taken the case, or be about to send its email. The lock rows stay
// locked until the close commits, so a job that starts meanwhile waits, and then finds the case closed.
async function jobRuns(caseRecord, transaction) {
  const { lockNames } = require('../pipeline/service'); // at call time: it loads every job module
  const { LANES } = require('../review-lane/lane');
  const inProgress = CASE_STATUSES[caseRecord.currentStatus]?.group === 'in_progress';
  // The reading job is the slowest and takes only cases in progress: it does not hold up the others.
  const names = [...lockNames(caseRecord.source).filter((name) => inProgress || !name.endsWith('claim-recognition')), LANES[caseRecord.source].lock];
  const locks = await JobLock.findAll({ where: { blockName: names }, order: [['blockName', 'ASC']], lock: transaction.LOCK.SHARE, transaction });
  return locks.some((lock) => lock.running && Date.now() - new Date(lock.startedAt).getTime() < LOCK_STALE_MS);
}

// The move and its history entry together, only if the case is still where it was.
async function move(caseRecord, newStatus, event, options = {}) {
  return sequelize.transaction(async (transaction) => {
    if (!options.reopen && await jobRuns(caseRecord, transaction)) {
      return { status: 409, error: 'The system is running a job now and can be working on this case. Try again in a few minutes.' };
    }
    const [count] = await Case.update(
      { currentStatus: newStatus, reviewPendingAt: null, reviewPendingBy: null },
      { where: { id: caseRecord.id, currentStatus: caseRecord.currentStatus }, transaction, ...options }
    );
    if (count !== 1) return { status: 409, error: CHANGED };
    await CaseEvent.create({ caseId: caseRecord.id, blockName: BLOCK_NAME, prevStatus: caseRecord.currentStatus, newStatus, ...event }, { transaction });
    return { previousStatus: caseRecord.currentStatus, currentStatus: newStatus };
  });
}

/** Closes a stuck case. Returns { previousStatus, currentStatus } or { status, error }. */
async function closeCase(caseRecord, { operator, comment }) {
  const settings = await getSettings();
  const state = closeState(caseRecord, settings);
  if (!state.allowed) return { status: 400, error: state.reason };
  return move(caseRecord, CLOSED_STATUS[caseRecord.source], { reasonCode: 'CASE_CLOSED', message: `Closed by ${operator} — ${comment}` });
}

/** Back to the status the case was closed at; an email case whose customer sent documents meanwhile is read again. */
async function reopenCase(caseRecord, { operator, comment }) {
  if (CASE_STATUSES[caseRecord.currentStatus]?.group !== 'closed') return { status: 400, error: 'The case is not closed.' };
  const closing = await CaseEvent.findOne({ where: { caseId: caseRecord.id, reasonCode: 'CASE_CLOSED' }, order: [['createdAt', 'DESC']] });
  if (!closing) return { status: 409, error: 'The case history does not say where the case was closed.' };
  // Email intake stored the reply but did not restart the case. (An API case: api-reply-intake finds such a reply itself.)
  const reply = caseRecord.source === 'EMAIL' && require('../email-intake/service').AWAITING_CUSTOMER_STATUSES.includes(closing.prevStatus)
    && await CaseEvent.findOne({ where: { caseId: caseRecord.id, reasonCode: 'ATTACHMENT_ON_NON_AWAITING_STATUS', createdAt: { [Op.gt]: closing.createdAt } } });
  return move(caseRecord, reply ? 'READY_FOR_DOCUMENT_READING' : closing.prevStatus, { reasonCode: 'CASE_REOPENED', message: `Reopened by ${operator} — ${comment}` }, { reopen: true });
}

module.exports = { closeState, closeCase, reopenCase };
