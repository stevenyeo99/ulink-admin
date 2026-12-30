const { PipelineRun, PipelineRunStep } = require('../../db/models');
const config = require('../../config');
const logger = require('../../utils/logger');
const jobLock = require('../../jobs/jobLock');
const { getSettings } = require('../settings/settings');

const emailIntakeService = require('../email-intake/service');
const claimRecognitionService = require('../claim-recognition/service');
const documentCheckingService = require('../document-checking/service');
const memberVerificationService = require('../member-verification/service');
const emailSenderService = require('../email-sender/service');
const consoleUploadService = require('../console-upload/service');
const consoleBarcodeService = require('../console-barcode/service');
const iasClaimPreparationService = require('../ias-claim-preparation/service');
const iasClaimCreationService = require('../ias-claim-creation/service');
const iasClaimStpService = require('../ias-claim-stp/service');
const freshdeskTicketUpdateService = require('../freshdesk-ticket-update/service');
const apiClaimIntakeService = require('../api-claim-intake/service');
const apiConsoleWatchService = require('../api-console-watch/service');
const apiMaterialDownloadService = require('../api-material-download/service');
const apiReplyIntakeService = require('../api-reply-intake/service');
const apiClaimRecognitionService = require('../api-claim-recognition/service');
const apiMemberVerificationService = require('../api-member-verification/service');
const apiDocumentCheckingService = require('../api-document-checking/service');
const apiEmailSenderService = require('../api-email-sender/service');
const apiConsoleUploadService = require('../api-console-upload/service');
const apiConsoleBarcodeService = require('../api-console-barcode/service');
const apiClaimPreparationService = require('../api-claim-preparation/service');
const apiClaimRevisionService = require('../api-claim-revision/service');
const apiClaimStpService = require('../api-claim-stp/service');

// Fixed order — later steps read the Case.currentStatus earlier steps write, per
// docs/imp/day1/jobs-registry.md's "Orchestrator" section. Each block keeps its own
// independent /api/jobs/<name>/run endpoint too; this only consolidates scheduling.
//
// member-verification now runs BEFORE document-checking (swapped 2026-09-01 per demo
// feedback — end user wants member/coverage eligibility checked first). See those two
// modules' own service.js comments for the currentStatus values each reads/writes:
// member-verification now takes RECOGNIZED and hands off via READY_FOR_DOCUMENT_CHECKING;
// document-checking now takes that and is the one that writes the final MEMBER_VERIFIED
// gate. MEMBER_VERIFIED as a literal string is unchanged and still means "both checks
// passed" — only which job sets it changed. ias-claim-preparation itself now reads
// DOCUMENTS_UPLOADED instead (console-upload sits in between as of 2026-09-15 — see below).
//
// Email tasks are split into four visible steps so the console can show which category is
// loading. Each step still uses the same idempotent sender, filtered to its own task types.
const STEPS = [
  ['email-intake', emailIntakeService],
  ['claim-recognition', claimRecognitionService],
  // Right after recognition, so the claim-received acknowledgement (17/09 meeting, action 6)
  // and the "not recognised" notice go out before the slower checks run.
  ['email-sender-claim-recognition', { run: () => emailSenderService.run({ taskTypes: ['DOCUMENT_COMPLETE_ACK', 'SUBMISSION_NOT_RECOGNIZED'] }) }],
  ['member-verification', memberVerificationService],
  ['document-checking', documentCheckingService],
  ['email-sender-member-verification', { run: () => emailSenderService.run({ taskTypes: ['MEMBER_VERIFY_ISSUE'] }) }],
  // The customer's missing-documents email and the team's internal copy (DOCUMENTS_INCOMPLETE).
  ['email-sender-document-checking', { run: () => emailSenderService.run({ taskTypes: ['MISSING_DOCUMENTS', 'DOCUMENTS_INCOMPLETE'] }) }],
  // Added 2026-09-15 — copies a cleared AYAS-reimbursement case's documents to the shared
  // console folder and generates its barcode (Case.consoleBarcode) before ias-claim-
  // preparation needs it. MEMBER_VERIFIED -> DOCUMENTS_UPLOADED; see
  // modules/console-upload/service.js.
  ['console-upload', consoleUploadService],
  // cl-upload only (CONSOLE_UPLOAD_METHOD=cl-upload): picks up the barcode the console creates later
  // (CONSOLE_BARCODE_PENDING -> DOCUMENTS_UPLOADED); nothing to do for the folder method.
  ['console-barcode', consoleBarcodeService],
  ['email-sender-console-upload', { run: () => emailSenderService.run({ taskTypes: ['CONSOLE_UPLOAD_ISSUE'] }) }],
  ['ias-claim-preparation', iasClaimPreparationService],
  ['ias-claim-creation', iasClaimCreationService],
  ['email-sender-claim-approval-review', { run: () => emailSenderService.run({ taskTypes: ['CLAIM_APPROVAL_REVIEW', 'CLAIM_SUBMIT_ISSUE'] }) }],
  // Added 2026-09-15 — for STP (Case.isStp) claims only: polls IAS claim-status for the
  // settlement report, downloads it once ready, emails it to the customer.
  // CLAIM_CREATED -> CSR_SENT; see modules/ias-claim-stp/service.js. Runs before this last
  // email-sender pass so a CSR_REPORT task queued in the same run still sends immediately,
  // same reasoning as ias-claim-creation's own CLAIM_CREATED_NOTIFICATION task above.
  ['ias-claim-stp', iasClaimStpService],
  ['email-sender-csr-report', { run: () => emailSenderService.run({ taskTypes: ['CSR_REPORT'] }) }],
  // Freshdesk only: the ticket shows the case's progress (FRESHDESK_TICKET_UPDATE_PLAN.md). Once, at the end, so each
  // changed case costs one ticket read per run (Freshdesk rate limit). Skipped on the IMAP driver.
  ['freshdesk-ticket-update', freshdeskTicketUpdateService],
];

// API case workflow (docs/imp/day1/api-case-workflow.md section 5) — its own orchestrator,
// POST /api/jobs/api-pipeline/run. Only jobs that exist are listed; each phase adds its own
// (email-intake joins when API replies are routed, Phase 4). Its jobs only ever select
// source='API' cases, and the email STEPS above can't see them (DB check on ulink_cases).
const apiRepliesIntake = {
  run: () => emailIntakeService.run({ repliesOnly: true }),
  async notConfiguredReason() {
    const mailbox = await emailIntakeService.notConfiguredReason();
    if (mailbox) return mailbox;
    const settings = await getSettings();
    if (settings.emailCasesEnabled) return 'the email pipeline reads the mailbox (email cases on)';
    return null;
  },
};

const SHARED_LOCKS = { 'api-mailbox-replies': 'email-intake' };

const API_STEPS = [
  ['api-claim-intake', apiClaimIntakeService],
  // Cases waiting on documents: new ones in the console (uploaded from the case page, or by anyone) → downloaded
  // next, and the case is checked again (SYSTEM_4 E4-04).
  ['api-console-watch', apiConsoleWatchService],
  ['api-material-download', apiMaterialDownloadService],
  // A member's email reply with documents is taken as a case-page upload (API_MEMBER_REPLY_PLAN.md Phase 1). Skipped
  // while the missing-documents email is switched off: ULINK then emails the member and uploads what comes back itself.
  // While email cases are off, the email pipeline reads no mailbox: this read takes the replies to API cases only, and
  // leaves every other email for the email pipeline (API_MEMBER_REPLY_PLAN.md Phase 2). It takes the email pipeline's
  // email-intake lock (executeSteps), so the two never read the mailbox at once.
  ['api-mailbox-replies', apiRepliesIntake],
  ['api-reply-intake', apiReplyIntakeService],
  ['api-claim-recognition', apiClaimRecognitionService],
  ['api-member-verification', apiMemberVerificationService],
  ['api-document-checking', apiDocumentCheckingService],
  // Case-page uploads (read already) go to the IAS console, and their barcodes are awaited, before the IAS revision.
  ['api-console-upload', apiConsoleUploadService],
  ['api-console-barcode', apiConsoleBarcodeService],
  ['api-claim-preparation', apiClaimPreparationService],
  ['api-claim-revision', apiClaimRevisionService],
  ['api-claim-stp', apiClaimStpService],
  // Sends what the jobs above asked for (own sender — never the email pipeline's email-sender).
  ['api-email-sender', apiEmailSenderService],
  // Freshdesk only: an API case with a ticket shows its progress there too (API_TICKET_PLAN.md Phase 2). At the end,
  // after the sender, so a ticket opened in this run is updated in it. Its own lock name: the email pipeline's run of
  // the step works on email cases only.
  ['api-freshdesk-ticket-update', {
    run: () => freshdeskTicketUpdateService.run({ source: 'API' }),
    notConfiguredReason: freshdeskTicketUpdateService.notConfiguredReason,
  }],
];

const PIPELINES = { EMAIL: STEPS, API: API_STEPS };

function withTimeout(promise, ms, blockName) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${blockName} timed out after ${ms}ms`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/**
 * Runs one step: acquires that block's own per-block lock (same one its individual
 * /run endpoint uses), so this can never run a block concurrently with either a
 * separate cron trigger of that same block or another pipeline run. If the lock is
 * held, or the service isn't set up here (notConfiguredReason), the step is SKIPPED, not
 * FAILED — that's expected/healthy, not an error.
 */
// lockName: the job lock to take (default blockName); null takes none — the review lane, whose own lane lock already
// keeps its rounds apart and whose cases lane 1 never takes (SYSTEM_5 review lane).
async function runStep(pipelineRunId, blockName, service, sequence, { lockName = blockName } = {}) {
  const step = await PipelineRunStep.create({
    pipelineRunId,
    blockName,
    sequence,
    status: 'PENDING',
  });

  // A step whose service isn't set up here (email-intake with no inbox, or the mailbox switched off) is SKIPPED
  // with the reason, not FAILED — a run without an inbox is normal (SYSTEM_4 E4-02), not an error every time.
  const notConfigured = await service.notConfiguredReason?.();
  if (notConfigured) {
    await step.update({ status: 'SKIPPED', skipReason: notConfigured, finishedAt: new Date() });
    return;
  }

  const acquired = lockName === null || (await jobLock.acquire(lockName));
  if (!acquired) {
    await step.update({ status: 'SKIPPED', skipReason: 'already_running', finishedAt: new Date() });
    return;
  }

  await step.update({ status: 'RUNNING', startedAt: new Date() });

  try {
    const result = await withTimeout(service.run(), config.pipeline.stepTimeoutMs, blockName);
    await step.update({ status: 'DONE', resultSummary: result, finishedAt: new Date() });
  } catch (error) {
    logger.error(`Pipeline step ${blockName} failed`, { error: error.message, stack: error.stack });
    await step.update({ status: 'FAILED', errorMessage: error.message, finishedAt: new Date() });
    // Deliberately not rethrown — continue-on-error, see modules/pipeline/service.js's
    // module comment / docs/imp/day1/jobs-registry.md. Every step here is already
    // decoupled via Case.currentStatus and idempotent, so one step failing doesn't
    // invalidate the rest; aborting would just delay unrelated work.
  } finally {
    if (lockName !== null) await jobLock.release(lockName);
  }
}

// Every email sender step shares one lock with the email review lane's sender (SYSTEM_5): a task is never sent
// by two senders at once (a task is only marked SENT after it went out).
// The API pipeline's mailbox read shares email-intake's lock the same way (one mailbox, one reader at a time).
const lockNameOf = (blockName) => (blockName.startsWith('email-sender') ? 'email-sender' : (SHARED_LOCKS[blockName] || blockName));

// The job locks of a pipeline's steps (Close case waits for them, modules/case-close).
const lockNames = (pipeline) => [...new Set(PIPELINES[pipeline].map(([blockName]) => lockNameOf(blockName)))];

/**
 * Creates the PipelineRun row and returns immediately — split out from executeSteps()
 * so a caller (controllers/job/pipelineController.js) can respond with the new run's id
 * right away, then let the actual step loop run in the background, same fire-and-forget
 * shape as every individual job endpoint.
 */
async function startRun(pipeline = 'EMAIL') {
  return PipelineRun.create({ pipeline, status: 'RUNNING', startedAt: new Date() });
}

/**
 * Runs the run's own pipeline steps in order against an already-created PipelineRun, then
 * finalizes it. `onlySteps` (step names, validated by the caller against stepNames()) runs just
 * those, still in pipeline order — the console's "Run this step" for debugging one job. Omitted,
 * every step runs, exactly as before.
 */
async function executeSteps(pipelineRun, onlySteps = null) {
  try {
    let sequence = 0;
    const steps = PIPELINES[pipelineRun.pipeline].filter(([blockName]) => !onlySteps || onlySteps.includes(blockName));
    for (const [blockName, service] of steps) {
      await runStep(pipelineRun.id, blockName, service, sequence, { lockName: lockNameOf(blockName) });
      sequence += 1;
    }

    const failedCount = await PipelineRunStep.count({ where: { pipelineRunId: pipelineRun.id, status: 'FAILED' } });
    await pipelineRun.update({
      status: failedCount > 0 ? 'COMPLETED_WITH_ERRORS' : 'COMPLETED',
      finishedAt: new Date(),
    });
  } catch (error) {
    logger.error('Pipeline run failed', { pipelineRunId: pipelineRun.id, error: error.message, stack: error.stack });
    await pipelineRun.update({ status: 'FAILED', finishedAt: new Date() });
  }

  return pipelineRun;
}

/** Convenience wrapper (startRun + executeSteps) — useful for tests/manual invocation. */
async function run() {
  const pipelineRun = await startRun();
  return executeSteps(pipelineRun);
}

// The step names a pipeline accepts (e.g. for a single-step run).
function stepNames(pipeline) {
  return PIPELINES[pipeline].map(([blockName]) => blockName);
}

module.exports = { lockNames, run, startRun, executeSteps, stepNames, runStep, STEPS, API_STEPS, PIPELINES };
