const express = require('express');
const createJobRouter = require('./createJobRouter');

const emailIntakeService = require('../../modules/email-intake/service');
const claimRecognitionService = require('../../modules/claim-recognition/service');
const documentCheckingService = require('../../modules/document-checking/service');
const emailSenderService = require('../../modules/email-sender/service');
const memberVerificationService = require('../../modules/member-verification/service');
const consoleUploadService = require('../../modules/console-upload/service');
const consoleBarcodeService = require('../../modules/console-barcode/service');
const iasClaimPreparationService = require('../../modules/ias-claim-preparation/service');
const iasClaimCreationService = require('../../modules/ias-claim-creation/service');
const iasClaimStpService = require('../../modules/ias-claim-stp/service');
const apiClaimIntakeService = require('../../modules/api-claim-intake/service');
const apiMaterialDownloadService = require('../../modules/api-material-download/service');
const apiConsoleWatchService = require('../../modules/api-console-watch/service');
const apiClaimRecognitionService = require('../../modules/api-claim-recognition/service');
const apiMemberVerificationService = require('../../modules/api-member-verification/service');
const apiDocumentCheckingService = require('../../modules/api-document-checking/service');
const apiEmailSenderService = require('../../modules/api-email-sender/service');
const apiReplyIntakeService = require('../../modules/api-reply-intake/service');
const apiConsoleUploadService = require('../../modules/api-console-upload/service');
const apiConsoleBarcodeService = require('../../modules/api-console-barcode/service');
const apiClaimPreparationService = require('../../modules/api-claim-preparation/service');
const apiClaimRevisionService = require('../../modules/api-claim-revision/service');
const apiClaimStpService = require('../../modules/api-claim-stp/service');
const iasClaimApprovalService = require('../../modules/ias-claim-approval/service');
const apiClaimApprovalService = require('../../modules/api-claim-approval/service');

const router = express.Router();

/**
 * @openapi
 * /api/jobs/email-intake/run:
 *   post:
 *     tags: [jobs]
 *     summary: Start the email-intake job (fire-and-forget)
 *     description: >
 *       Acquires the job lock and returns immediately — the actual fetch (unseen IMAP
 *       messages, Case + EmailThread matching, attachment storage, CaseEvent logging)
 *       runs in the background after the response is sent, so a slow or stuck downstream
 *       call (IMAP/DB) can never hang this request. The batch's result (processed count,
 *       per-message errors) is NOT returned here — check server logs or the CaseEvent/Case
 *       rows for the outcome. Guarded by a Postgres-backed lock (ulink_job_locks) so
 *       overlapping cron triggers skip instead of running concurrently; if the process
 *       crashes mid-run the lock can be cleared via POST .../release.
 *     requestBody:
 *       required: false
 *       description: No body needed — trigger only.
 *     responses:
 *       200:
 *         description: Started, or skipped because a prior run is still in progress
 *         content:
 *           application/json:
 *             schema:
 *               oneOf:
 *                 - type: object
 *                   properties:
 *                     block: { type: string }
 *                     started: { type: boolean }
 *                 - type: object
 *                   properties:
 *                     block: { type: string }
 *                     skipped: { type: boolean }
 *                     reason: { type: string }
 *             examples:
 *               started:
 *                 summary: Lock acquired, batch running in the background
 *                 value:
 *                   block: email-intake
 *                   started: true
 *               skipped:
 *                 summary: A prior run is still in progress
 *                 value:
 *                   block: email-intake
 *                   skipped: true
 *                   reason: already_running
 *
 * /api/jobs/email-intake/release:
 *   post:
 *     tags: [jobs]
 *     summary: Manually clear a stuck email-intake lock
 *     description: >
 *       Use when the API process died or was restarted mid-run, so the /run handler's
 *       cleanup never executed and ulink_job_locks is left with running=true forever.
 *       Idempotent — safe to call whether or not the lock was actually held.
 *     requestBody:
 *       required: false
 *       description: No body needed.
 *     responses:
 *       200:
 *         description: Lock cleared
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 block: { type: string }
 *                 released: { type: boolean }
 *                 wasLocked: { type: boolean, description: Whether the lock was actually held before this call. }
 *             example:
 *               block: email-intake
 *               released: true
 *               wasLocked: true
 *
 * /api/jobs/claim-recognition/run:
 *   post:
 *     tags: [jobs]
 *     summary: Start the claim-recognition job (fire-and-forget)
 *     description: >
 *       Acquires the job lock and returns immediately. In the background, for each case
 *       at currentStatus=READY_FOR_DOCUMENT_READING (up to CLAIM_RECOGNITION_BATCH_LIMIT
 *       per run): rasterizes every attachment across the whole case thread into page
 *       images, transcribes each page via a vision LLM call, then a text-only LLM call
 *       decides the route (against ulink_claim_routes) and extracts fields into a fixed
 *       JSON shape validated by ajv against the matched route's schema. Updates
 *       Case.currentStatus to RECOGNIZED / NOT_RECOGNIZED / MANUAL_REVIEW, sets
 *       Case.recognizedType/extractedFields, and logs a CaseEvent. On NOT_RECOGNIZED
 *       (submission didn't match any enabled claim route), also queues a
 *       SUBMISSION_NOT_RECOGNIZED EmailTask asking the sender to contact CS directly —
 *       deliberately not queued for MANUAL_REVIEW, since a route DID match there. On
 *       RECOGNIZED, queues the claim-received DOCUMENT_COMPLETE_ACK EmailTask (once per case).
 *       Same lock/release pattern as email-intake.
 *     requestBody:
 *       required: false
 *       description: No body needed — trigger only.
 *     responses:
 *       200:
 *         description: Started, or skipped because a prior run is still in progress
 *         content:
 *           application/json:
 *             schema:
 *               oneOf:
 *                 - type: object
 *                   properties:
 *                     block: { type: string }
 *                     started: { type: boolean }
 *                 - type: object
 *                   properties:
 *                     block: { type: string }
 *                     skipped: { type: boolean }
 *                     reason: { type: string }
 *             examples:
 *               started:
 *                 value: { block: claim-recognition, started: true }
 *               skipped:
 *                 value: { block: claim-recognition, skipped: true, reason: already_running }
 *
 * /api/jobs/claim-recognition/release:
 *   post:
 *     tags: [jobs]
 *     summary: Manually clear a stuck claim-recognition lock
 *     requestBody:
 *       required: false
 *       description: No body needed.
 *     responses:
 *       200:
 *         description: Lock cleared
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 block: { type: string }
 *                 released: { type: boolean }
 *                 wasLocked: { type: boolean }
 *             example:
 *               block: claim-recognition
 *               released: true
 *               wasLocked: true
 *
 * /api/jobs/document-checking/run:
 *   post:
 *     tags: [jobs]
 *     summary: Start the document-checking job (fire-and-forget)
 *     description: >
 *       Acquires the job lock and returns immediately. In the background, for each case
 *       at currentStatus=READY_FOR_DOCUMENT_CHECKING (up to DOCUMENT_CHECKING_BATCH_LIMIT
 *       per run — set by member-verification once it passes a case, since the step order
 *       swapped 2026-09-01 to check member/coverage eligibility first): runs the 11
 *       checklist evaluators (modules/document-checking/checklist.js) purely over
 *       Case.extractedFields — no LLM call, no external dependency, deterministic. Updates
 *       Case.currentStatus to MEMBER_VERIFIED (no issues — the final gate
 *       ias-claim-preparation reads, since this is now the last of the two checks) or
 *       INCOMPLETE (one or more issues), sets Case.documentCheckResult, and logs a
 *       CaseEvent. On INCOMPLETE, queues a MISSING_DOCUMENTS EmailTask (the claim-received
 *       acknowledgement is queued earlier, by claim-recognition). Same lock/release pattern as the other jobs. Note:
 *       "Incorrect bank details" is evaluated by member-verification, not here.
 *     requestBody:
 *       required: false
 *       description: No body needed — trigger only.
 *     responses:
 *       200:
 *         description: Started, or skipped because a prior run is still in progress
 *         content:
 *           application/json:
 *             schema:
 *               oneOf:
 *                 - type: object
 *                   properties:
 *                     block: { type: string }
 *                     started: { type: boolean }
 *                 - type: object
 *                   properties:
 *                     block: { type: string }
 *                     skipped: { type: boolean }
 *                     reason: { type: string }
 *             examples:
 *               started:
 *                 value: { block: document-checking, started: true }
 *               skipped:
 *                 value: { block: document-checking, skipped: true, reason: already_running }
 *
 * /api/jobs/document-checking/release:
 *   post:
 *     tags: [jobs]
 *     summary: Manually clear a stuck document-checking lock
 *     requestBody:
 *       required: false
 *       description: No body needed.
 *     responses:
 *       200:
 *         description: Lock cleared
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 block: { type: string }
 *                 released: { type: boolean }
 *                 wasLocked: { type: boolean }
 *             example:
 *               block: document-checking
 *               released: true
 *               wasLocked: true
 *
 * /api/jobs/email-sender/run:
 *   post:
 *     tags: [jobs]
 *     summary: Start the email-sender job (fire-and-forget)
 *     description: >
 *       Acquires the job lock and returns immediately. In the background, for each
 *       ulink_email_tasks row at status=PENDING (up to EMAIL_SENDER_BATCH_LIMIT per run):
 *       renders the task's template (modules/email-sender/templates.js), sends it via the
 *       configured channel adapter's sendReply (channels/imapSmtpChannel.js, SMTP) as a
 *       reply in the case's existing email thread, records the outbound EmailMessage,
 *       flips the task to SENT, and logs a CaseEvent. A per-task failure is retried on
 *       later runs up to EMAIL_SENDER_MAX_ATTEMPTS before the task is marked FAILED; it
 *       does not block other tasks in the same batch. Same lock/release pattern as the
 *       other jobs. Tasks are created by the jobs that decide them (e.g. claim-recognition
 *       queues DOCUMENT_COMPLETE_ACK, document-checking MISSING_DOCUMENTS), never by this job itself.
 *     requestBody:
 *       required: false
 *       description: No body needed — trigger only.
 *     responses:
 *       200:
 *         description: Started, or skipped because a prior run is still in progress
 *         content:
 *           application/json:
 *             schema:
 *               oneOf:
 *                 - type: object
 *                   properties:
 *                     block: { type: string }
 *                     started: { type: boolean }
 *                 - type: object
 *                   properties:
 *                     block: { type: string }
 *                     skipped: { type: boolean }
 *                     reason: { type: string }
 *             examples:
 *               started:
 *                 value: { block: email-sender, started: true }
 *               skipped:
 *                 value: { block: email-sender, skipped: true, reason: already_running }
 *
 * /api/jobs/email-sender/release:
 *   post:
 *     tags: [jobs]
 *     summary: Manually clear a stuck email-sender lock
 *     requestBody:
 *       required: false
 *       description: No body needed.
 *     responses:
 *       200:
 *         description: Lock cleared
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 block: { type: string }
 *                 released: { type: boolean }
 *                 wasLocked: { type: boolean }
 *             example:
 *               block: email-sender
 *               released: true
 *               wasLocked: true
 *
 * /api/jobs/member-verification/run:
 *   post:
 *     tags: [jobs]
 *     summary: Start the member-verification job (fire-and-forget)
 *     description: >
 *       Acquires the job lock and returns immediately. Runs BEFORE document-checking as of
 *       2026-09-01 (swapped per demo feedback — member/coverage eligibility is checked
 *       first now). In the background, for each case at currentStatus=RECOGNIZED or
 *       MEMBER_REVIEW_REQUIRED (up to MEMBER_VERIFICATION_BATCH_LIMIT per run,
 *       oldest-updated first — MEMBER_REVIEW_REQUIRED is included so a case that only
 *       failed due to stale IAS data can recover on a later run): calls the IAS
 *       GET_MEMBER_INFO_API with the claimant's NRC and accident date
 *       (modules/member-verification/iasClient.js), then runs deterministic Hard/Soft field
 *       comparisons (modules/member-verification/checks.js — coverage-active date range,
 *       DOB, bank details vs IAS's on-file payee record, policy number). Updates
 *       Case.currentStatus to READY_FOR_DOCUMENT_CHECKING (pass — picked up by
 *       document-checking next, the block that now owns the final MEMBER_VERIFIED gate) or
 *       MEMBER_REVIEW_REQUIRED (fail), sets Case.memberVerifyResult (evaluated summary) and
 *       Case.iasMemberInfoResponse (the raw IAS response verbatim, kept for the
 *       ias-claim-creation job and audit — see docs/imp/day1/jobs-registry.md), and logs a
 *       CaseEvent. On MEMBER_REVIEW_REQUIRED (any reasonCode — MEMBER_NOT_FOUND,
 *       COVERAGE_NOT_ACTIVE, MEMBER_DETAILS_MISMATCH, or BANK_DETAILS_MISMATCH), queues an
 *       INTERNAL-ONLY MEMBER_VERIFY_ISSUE EmailTask (SOP §11: these findings are held for
 *       internal verification/escalation, never sent to the customer — sent to
 *       INTERNAL_REVIEW_EMAIL, see modules/email-sender/service.js) with the reasonCode and
 *       diagnostic detail — deduped so a re-check finding the same outcome doesn't
 *       re-queue. A technical failure (IAS
 *       timeout/error, missing required fields) leaves the case at its current status for
 *       retry on the next run, same pattern as document-checking. Same lock/release pattern
 *       as the other jobs.
 *     requestBody:
 *       required: false
 *       description: No body needed — trigger only.
 *     responses:
 *       200:
 *         description: Started, or skipped because a prior run is still in progress
 *         content:
 *           application/json:
 *             schema:
 *               oneOf:
 *                 - type: object
 *                   properties:
 *                     block: { type: string }
 *                     started: { type: boolean }
 *                 - type: object
 *                   properties:
 *                     block: { type: string }
 *                     skipped: { type: boolean }
 *                     reason: { type: string }
 *             examples:
 *               started:
 *                 value: { block: member-verification, started: true }
 *               skipped:
 *                 value: { block: member-verification, skipped: true, reason: already_running }
 *
 * /api/jobs/member-verification/release:
 *   post:
 *     tags: [jobs]
 *     summary: Manually clear a stuck member-verification lock
 *     requestBody:
 *       required: false
 *       description: No body needed.
 *     responses:
 *       200:
 *         description: Lock cleared
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 block: { type: string }
 *                 released: { type: boolean }
 *                 wasLocked: { type: boolean }
 *             example:
 *               block: member-verification
 *               released: true
 *               wasLocked: true
 *
 * /api/jobs/console-upload/run:
 *   post:
 *     tags: [jobs]
 *     summary: Start the console-upload job (fire-and-forget)
 *     description: >
 *       Acquires the job lock and returns immediately. In the background, for each case at
 *       currentStatus=MEMBER_VERIFIED AND recognizedType='ayas_member_claim' (up to
 *       CONSOLE_UPLOAD_BATCH_LIMIT per run — the AYAS reimbursement route only, not every
 *       cleared case): gathers every inbound attachment on the case
 *       (modules/shared/gatherAttachments.js), copies each one (original stays in
 *       STORAGE_ROOT untouched) into CONSOLE_UPLOAD_ROOT under
 *       yyyy/MM/dd/{ddMMyyyy}{claimantName}-AYAS-{caseId}/ (today's date at upload time, not
 *       the original email-receipt date), and generates a barcode
 *       (docs/imp/demo/20260914/samples/console proto/demo_barcode_logic.md's format).
 *       Updates Case.currentStatus to DOCUMENTS_UPLOADED, sets Case.consoleBarcode and
 *       Case.consoleUploadResult (folder + file list), and logs a CaseEvent. A technical
 *       failure (disk I/O error) leaves the case at MEMBER_VERIFIED for retry on the next
 *       run, same pattern as every other job. Runs between document-checking/email-sender
 *       and ias-claim-preparation — the latter now reads DOCUMENTS_UPLOADED instead of
 *       MEMBER_VERIFIED, so the barcode is guaranteed to exist by the time it builds the
 *       CL_CLAIM_API payload. Same lock/release pattern as the other jobs.
 *     requestBody:
 *       required: false
 *       description: No body needed — trigger only.
 *     responses:
 *       200:
 *         description: Started, or skipped because a prior run is still in progress
 *         content:
 *           application/json:
 *             schema:
 *               oneOf:
 *                 - type: object
 *                   properties:
 *                     block: { type: string }
 *                     started: { type: boolean }
 *                 - type: object
 *                   properties:
 *                     block: { type: string }
 *                     skipped: { type: boolean }
 *                     reason: { type: string }
 *             examples:
 *               started:
 *                 value: { block: console-upload, started: true }
 *               skipped:
 *                 value: { block: console-upload, skipped: true, reason: already_running }
 *
 * /api/jobs/console-upload/release:
 *   post:
 *     tags: [jobs]
 *     summary: Manually clear a stuck console-upload lock
 *     requestBody:
 *       required: false
 *       description: No body needed.
 *     responses:
 *       200:
 *         description: Lock cleared
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 block: { type: string }
 *                 released: { type: boolean }
 *                 wasLocked: { type: boolean }
 *             example:
 *               block: console-upload
 *               released: true
 *               wasLocked: true
 *
 * /api/jobs/ias-claim-preparation/run:
 *   post:
 *     tags: [jobs]
 *     summary: Start the ias-claim-preparation job (fire-and-forget)
 *     description: >
 *       Acquires the job lock and returns immediately. In the background, for each case at
 *       currentStatus=MEMBER_VERIFIED (up to IAS_CLAIM_PREPARATION_BATCH_LIMIT per run):
 *       picks the best ICD-10 diagnosis code via the vector RAG in modules/icd10/ plus one
 *       LLM call (modules/ias-claim-preparation/diagnosisPicker.js), picks the best
 *       BenefitType/BenefitHead from the member's own plan's valid combinations via another
 *       LLM call (modules/ias-claim-preparation/benefitPicker.js), then builds the full
 *       CL_CLAIM_API request payload (modules/ias-claim-preparation/payloadBuilder.js,
 *       verified against the real sample in docs/imp/day1/IAS/ias_claim_submission_api.json).
 *       Sets Case.iasClaimPayload and Case.currentStatus=CLAIM_PAYLOAD_PREPARED, logs a
 *       CaseEvent. A diagnosis/benefit pick that comes back null does NOT block
 *       preparation — the payload still gets built and the case still proceeds, with those
 *       fields left null (IAS's own validation to catch, not pre-empted here). A technical
 *       failure (LLM error, missing extractedFields/iasMemberInfoResponse) leaves the case
 *       at MEMBER_VERIFIED for retry on the next run, same pattern as the other jobs. Same
 *       lock/release pattern as the other jobs.
 *     requestBody:
 *       required: false
 *       description: No body needed — trigger only.
 *     responses:
 *       200:
 *         description: Started, or skipped because a prior run is still in progress
 *         content:
 *           application/json:
 *             schema:
 *               oneOf:
 *                 - type: object
 *                   properties:
 *                     block: { type: string }
 *                     started: { type: boolean }
 *                 - type: object
 *                   properties:
 *                     block: { type: string }
 *                     skipped: { type: boolean }
 *                     reason: { type: string }
 *             examples:
 *               started:
 *                 value: { block: ias-claim-preparation, started: true }
 *               skipped:
 *                 value: { block: ias-claim-preparation, skipped: true, reason: already_running }
 *
 * /api/jobs/ias-claim-preparation/release:
 *   post:
 *     tags: [jobs]
 *     summary: Manually clear a stuck ias-claim-preparation lock
 *     requestBody:
 *       required: false
 *       description: No body needed.
 *     responses:
 *       200:
 *         description: Lock cleared
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 block: { type: string }
 *                 released: { type: boolean }
 *                 wasLocked: { type: boolean }
 *             example:
 *               block: ias-claim-preparation
 *               released: true
 *               wasLocked: true
 *
 * /api/jobs/ias-claim-creation/run:
 *   post:
 *     tags: [jobs]
 *     summary: Start the ias-claim-creation job (fire-and-forget)
 *     description: >
 *       Acquires the job lock and returns immediately. In the background, for each case at
 *       currentStatus=CLAIM_PAYLOAD_PREPARED (up to IAS_CLAIM_CREATION_BATCH_LIMIT per run):
 *       submits Case.iasClaimPayload to the real IAS CL_CLAIM_API
 *       (modules/ias-claim-creation/iasClaimClient.js). On success, sets
 *       Case.currentStatus=CLAIM_CREATED, Case.claimNo (the real assigned claim number),
 *       Case.iasClaimResult, logs a CaseEvent, and queues an INTERNAL-ONLY
 *       CLAIM_APPROVAL_REVIEW EmailTask (hand-over to JD3 (approval in IAS), sent to
 *       INTERNAL_REVIEW_EMAIL — this system can't detect JD3's later approval, so the
 *       customer's claim-number notice is now a manual step outside this system, not
 *       automatic; the claim-received DOCUMENT_COMPLETE_ACK, sent at claim recognition, is
 *       unrelated and unaffected). On a real business rejection from IAS (success:false
 *       with a reason, e.g. "Claim already exists"), sets
 *       Case.currentStatus=CLAIM_SUBMIT_FAILED, stores the error, and queues an
 *       INTERNAL-ONLY CLAIM_SUBMIT_ISSUE EmailTask with the real IAS rejection reason (SOP
 *       §11: held for internal follow-up, not sent to the customer) —
 *       this is NOT retried, since retrying a definitive rejection would never resolve it;
 *       needs manual follow-up. A technical failure (timeout, network error, missing iasClaimPayload)
 *       leaves the case at CLAIM_PAYLOAD_PREPARED for retry on the next run — this IS
 *       retried, same pattern as the other jobs. Same lock/release pattern as the other
 *       jobs. Non-idempotent, real external side effect — unlike every other job here,
 *       there's no dry-run/validate-only mode confirmed on IAS's side.
 *     requestBody:
 *       required: false
 *       description: No body needed — trigger only.
 *     responses:
 *       200:
 *         description: Started, or skipped because a prior run is still in progress
 *         content:
 *           application/json:
 *             schema:
 *               oneOf:
 *                 - type: object
 *                   properties:
 *                     block: { type: string }
 *                     started: { type: boolean }
 *                 - type: object
 *                   properties:
 *                     block: { type: string }
 *                     skipped: { type: boolean }
 *                     reason: { type: string }
 *             examples:
 *               started:
 *                 value: { block: ias-claim-creation, started: true }
 *               skipped:
 *                 value: { block: ias-claim-creation, skipped: true, reason: already_running }
 *
 * /api/jobs/ias-claim-creation/release:
 *   post:
 *     tags: [jobs]
 *     summary: Manually clear a stuck ias-claim-creation lock
 *     requestBody:
 *       required: false
 *       description: No body needed.
 *     responses:
 *       200:
 *         description: Lock cleared
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 block: { type: string }
 *                 released: { type: boolean }
 *                 wasLocked: { type: boolean }
 *             example:
 *               block: ias-claim-creation
 *               released: true
 *               wasLocked: true
 *
 * /api/jobs/ias-claim-stp/run:
 *   post:
 *     tags: [jobs]
 *     summary: Start the ias-claim-stp job (fire-and-forget)
 *     description: >
 *       Acquires the job lock and returns immediately. In the background, for each case at
 *       currentStatus=CLAIM_CREATED AND isStp=true (up to CSR_UPLOAD_BATCH_LIMIT per run —
 *       STP claims only, not every created claim): calls the IAS claim-status API looking
 *       for a results[] row with SCMA_OID_CL_STATUS=CL_STATUS_FC and a non-empty
 *       FILENAME/PATH (the settlement report). If none exists yet, that's a normal wait
 *       state — the case is left at CLAIM_CREATED for the next run, not treated as an
 *       error. Once found, downloads the file and writes it under
 *       CSR_UPLOAD_ROOT/yyyy/MM/dd/{claimNo}/CSR/, queues a customer-facing CSR_REPORT
 *       EmailTask with the PDF attached, and moves the case to CSR_SENT. A technical
 *       failure (IAS timeout/error, disk I/O error) leaves the case at CLAIM_CREATED for
 *       retry, same pattern as every other job. Same lock/release pattern as the other
 *       jobs.
 *     requestBody:
 *       required: false
 *       description: No body needed — trigger only.
 *     responses:
 *       200:
 *         description: Started, or skipped because a prior run is still in progress
 *         content:
 *           application/json:
 *             schema:
 *               oneOf:
 *                 - type: object
 *                   properties:
 *                     block: { type: string }
 *                     started: { type: boolean }
 *                 - type: object
 *                   properties:
 *                     block: { type: string }
 *                     skipped: { type: boolean }
 *                     reason: { type: string }
 *             examples:
 *               started:
 *                 value: { block: ias-claim-stp, started: true }
 *               skipped:
 *                 value: { block: ias-claim-stp, skipped: true, reason: already_running }
 *
 * /api/jobs/ias-claim-stp/release:
 *   post:
 *     tags: [jobs]
 *     summary: Manually clear a stuck ias-claim-stp lock
 *     requestBody:
 *       required: false
 *       description: No body needed.
 *     responses:
 *       200:
 *         description: Lock cleared
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 block: { type: string }
 *                 released: { type: boolean }
 *                 wasLocked: { type: boolean }
 *             example:
 *               block: ias-claim-stp
 *               released: true
 *               wasLocked: true
 */
router.use('/email-intake', createJobRouter('email-intake', emailIntakeService));
router.use('/claim-recognition', createJobRouter('claim-recognition', claimRecognitionService));
router.use('/document-checking', createJobRouter('document-checking', documentCheckingService));
router.use('/email-sender', createJobRouter('email-sender', emailSenderService));
router.use('/member-verification', createJobRouter('member-verification', memberVerificationService));
router.use('/console-upload', createJobRouter('console-upload', consoleUploadService));
/**
 * @openapi
 * /api/jobs/console-barcode/run:
 *   post:
 *     tags: [jobs]
 *     summary: Start the console-barcode job (fire-and-forget)
 *     description: >
 *       Email cases uploaded by cl-upload wait at CONSOLE_BARCODE_PENDING for the console to create their
 *       barcode (about every 15 minutes). Asks the console middleware for scanId API-<TpaCaseNumber>; once
 *       a barcode newer than the upload is there, saves every barcode of the case (barcode + suppBarcode1..5)
 *       and moves the case to DOCUMENTS_UPLOADED. After CONSOLE_BARCODE_WAIT_MINUTES without one:
 *       CONSOLE_BARCODE_MISSING (needs review, internal email) — still checked on every run.
 *     responses:
 *       200:
 *         description: Started, or skipped because a prior run is still in progress
 */
router.use('/console-barcode', createJobRouter('console-barcode', consoleBarcodeService));
router.use('/ias-claim-preparation', createJobRouter('ias-claim-preparation', iasClaimPreparationService));
router.use('/ias-claim-creation', createJobRouter('ias-claim-creation', iasClaimCreationService));
router.use('/ias-claim-stp', createJobRouter('ias-claim-stp', iasClaimStpService));

/**
 * @openapi
 * /api/jobs/api-claim-intake/run:
 *   post:
 *     tags: [jobs]
 *     summary: Start the api-claim-intake job (fire-and-forget) — API case workflow, step 1
 *     description: >
 *       Lists today's (Myanmar time) claims from IAS get_claim_api and creates one API case
 *       (source=API, API_RECEIVED) per clNo not seen before. A clNo that already has a case is
 *       left untouched, so re-running is safe. Returns immediately; the outcome is in the server
 *       log and the new cases' ulink_case_events rows. To look at IAS's list for any date range
 *       without saving, use GET /api/dev/api-claim-intake/preview. See
 *       docs/imp/day1/api-case-workflow.md section 6.1.
 *     requestBody:
 *       required: false
 *       description: No body needed — trigger only.
 *     responses:
 *       200:
 *         description: Started, or skipped because a prior run is still in progress
 *         content:
 *           application/json:
 *             examples:
 *               started:
 *                 value: { block: api-claim-intake, started: true }
 *               skipped:
 *                 value: { block: api-claim-intake, skipped: true, reason: already_running }
 *
 * /api/jobs/api-claim-intake/release:
 *   post:
 *     tags: [jobs]
 *     summary: Manually clear a stuck api-claim-intake lock
 *     responses:
 *       200:
 *         description: Lock cleared
 *         content:
 *           application/json:
 *             example: { block: api-claim-intake, released: true, wasLocked: true }
 */
router.use('/api-claim-intake', createJobRouter('api-claim-intake', apiClaimIntakeService));

/**
 * @openapi
 * /api/jobs/api-material-download/run:
 *   post:
 *     tags: [jobs]
 *     summary: Start the api-material-download job (fire-and-forget) — API case workflow, step 2
 *     description: >
 *       For each API_RECEIVED case, takes api-claim-intake's output, lists console scan
 *       API-{tpaCaseNumber} through ulink-console-middleware, downloads its images as a zip and
 *       stores each as a case document (existing ones skipped), then moves the case to
 *       API_MATERIALS_DOWNLOADED. No images yet: waits API_MATERIAL_GRACE_MINUTES after the claim,
 *       then API_NO_DOCUMENTS. A partial download or middleware failure leaves the case at
 *       API_RECEIVED for the next run. See docs/imp/day1/api-case-workflow.md section 6.3.
 *     responses:
 *       200:
 *         description: Started, or skipped because a prior run is still in progress
 *         content:
 *           application/json:
 *             examples:
 *               started:
 *                 value: { block: api-material-download, started: true }
 *               skipped:
 *                 value: { block: api-material-download, skipped: true, reason: already_running }
 *
 * /api/jobs/api-material-download/release:
 *   post:
 *     tags: [jobs]
 *     summary: Manually clear a stuck api-material-download lock
 *     responses:
 *       200:
 *         description: Lock cleared
 */
router.use('/api-material-download', createJobRouter('api-material-download', apiMaterialDownloadService));

/**
 * @openapi
 * /api/jobs/api-console-watch/run:
 *   post:
 *     tags: [jobs]
 *     summary: Start the api-console-watch job (fire-and-forget) — new console documents for API cases waiting on them
 *     description: >
 *       For each API case waiting on documents (API_NO_DOCUMENTS, API_CLAIM_SUSPENDED, API_DOCUMENTS_REVIEW,
 *       API_DOCUMENTS_UNSURE, API_DOCUMENTS_UPLOADED, API_UPLOAD_NOT_IN_CONSOLE), lists console scan API-{tpaCaseNumber}
 *       and looks for a submission the case doesn't have yet (case-page uploads sent by api-console-upload are skipped).
 *       Found → API_NEW_DOCUMENTS (api-material-download fetches it and the case is checked again). An old-flow upload
 *       from the case page (API_DOCUMENTS_UPLOADED) not in the console after CONSOLE_BARCODE_WAIT_MINUTES →
 *       API_UPLOAD_NOT_IN_CONSOLE. SYSTEM_4 E4-04.
 *     responses:
 *       200:
 *         description: Started, or skipped because a prior run is still in progress
 *
 * /api/jobs/api-console-watch/release:
 *   post:
 *     tags: [jobs]
 *     summary: Manually clear a stuck api-console-watch lock
 *     responses:
 *       200:
 *         description: Lock cleared
 */
router.use('/api-console-watch', createJobRouter('api-console-watch', apiConsoleWatchService));

/**
 * @openapi
 * /api/jobs/api-claim-recognition/run:
 *   post:
 *     tags: [jobs]
 *     summary: Start the api-claim-recognition job (fire-and-forget) — API case workflow, step 3
 *     description: >
 *       For each API_MATERIALS_DOWNLOADED case, takes api-material-download's output (the case
 *       documents) and reads them with the email flow's own OCR — same transcription prompt, same
 *       ayas_member_claim extraction (no route decision: API claims are always AYAS member
 *       claims). API_RECOGNIZED, or API_MANUAL_REVIEW if the extraction doesn't fit the schema.
 *       Real LLM calls. See docs/imp/day1/api-case-workflow.md section 6.4.
 *     responses:
 *       200:
 *         description: Started, or skipped because a prior run is still in progress
 *
 * /api/jobs/api-claim-recognition/release:
 *   post:
 *     tags: [jobs]
 *     summary: Manually clear a stuck api-claim-recognition lock
 *     responses:
 *       200:
 *         description: Lock cleared
 */
router.use('/api-claim-recognition', createJobRouter('api-claim-recognition', apiClaimRecognitionService));

/**
 * @openapi
 * /api/jobs/api-member-verification/run:
 *   post:
 *     tags: [jobs]
 *     summary: Start the api-member-verification job (fire-and-forget) — API case workflow, step 4
 *     description: >
 *       For API_RECOGNIZED cases (and API_MEMBER_REVIEW_REQUIRED ones, re-checked every run like
 *       email cases), runs the email flow's own member check (IAS member lookup + rules) on
 *       api-claim-recognition's extracted fields. API_READY_FOR_DOCUMENT_CHECKING or
 *       API_MEMBER_REVIEW_REQUIRED. Real IAS call. See docs/imp/day1/api-case-workflow.md 6.5.
 *     responses:
 *       200:
 *         description: Started, or skipped because a prior run is still in progress
 *
 * /api/jobs/api-member-verification/release:
 *   post:
 *     tags: [jobs]
 *     summary: Manually clear a stuck api-member-verification lock
 *     responses:
 *       200:
 *         description: Lock cleared
 *
 * /api/jobs/api-document-checking/run:
 *   post:
 *     tags: [jobs]
 *     summary: Start the api-document-checking job (fire-and-forget) — API case workflow, step 5
 *     description: >
 *       For API_READY_FOR_DOCUMENT_CHECKING cases, runs the email flow's own document checklist
 *       and judgments on api-claim-recognition's extracted fields. API_DOCUMENTS_VERIFIED or
 *       API_INCOMPLETE. Real LLM calls. See docs/imp/day1/api-case-workflow.md 6.5.
 *     responses:
 *       200:
 *         description: Started, or skipped because a prior run is still in progress
 *
 * /api/jobs/api-document-checking/release:
 *   post:
 *     tags: [jobs]
 *     summary: Manually clear a stuck api-document-checking lock
 *     responses:
 *       200:
 *         description: Lock cleared
 */
router.use('/api-member-verification', createJobRouter('api-member-verification', apiMemberVerificationService));
router.use('/api-document-checking', createJobRouter('api-document-checking', apiDocumentCheckingService));

/**
 * @openapi
 * /api/jobs/api-email-sender/run:
 *   post:
 *     tags: [jobs]
 *     summary: Start the api-email-sender job (fire-and-forget) — sends API case emails
 *     description: >
 *       Sends every email an API case job asked for in its output (member issue → internal,
 *       missing documents / acknowledgement → API_CASE_CUSTOMER_EMAIL), with the email flow's own
 *       templates. The first email starts the case's thread; the subject carries the
 *       tpaCaseNumber. Separate from email-sender (never touches ulink_email_tasks). A repeat of
 *       the last email of the same type is skipped. Real SMTP. See
 *       docs/imp/day1/api-case-workflow.md section 7.1.
 *     responses:
 *       200:
 *         description: Started, or skipped because a prior run is still in progress
 *
 * /api/jobs/api-email-sender/release:
 *   post:
 *     tags: [jobs]
 *     summary: Manually clear a stuck api-email-sender lock
 *     responses:
 *       200:
 *         description: Lock cleared
 */
router.use('/api-email-sender', createJobRouter('api-email-sender', apiEmailSenderService));

/**
 * @openapi
 * /api/jobs/api-reply-intake/run:
 *   post:
 *     tags: [jobs]
 *     summary: Start the api-reply-intake job (fire-and-forget) — customer replies to API emails
 *     description: >
 *       For API cases waiting on documents (the case-page upload statuses), takes the member replies
 *       email-intake stored on the case's thread after the system first emailed the member, that no
 *       earlier round handled. New attachments (by content) are taken as a case-page upload → one
 *       merged PDF, API_UPLOAD_RECEIVED. Refused files → stays waiting, the team is emailed. No new
 *       attachment → stays waiting; a missing-documents reminder is asked for. Skipped while the
 *       missing-documents email is switched off. See docs/imp/CR/SYSTEM_6/freshdesk/API_MEMBER_REPLY_PLAN.md.
 *     responses:
 *       200:
 *         description: Started, or skipped because a prior run is still in progress
 *
 * /api/jobs/api-reply-intake/release:
 *   post:
 *     tags: [jobs]
 *     summary: Manually clear a stuck api-reply-intake lock
 *     responses:
 *       200:
 *         description: Lock cleared
 */
router.use('/api-reply-intake', createJobRouter('api-reply-intake', apiReplyIntakeService));

/**
 * @openapi
 * /api/jobs/api-console-upload/run:
 *   post:
 *     tags: [jobs]
 *     summary: Start the api-console-upload job (fire-and-forget) — case-page uploads to the IAS console
 *     description: >
 *       For API_DOCUMENTS_VERIFIED and API_INCOMPLETE cases, sends each case-page upload not in the console yet (one
 *       merged PDF per upload) through cl-upload → API_CONSOLE_BARCODE_PENDING. Nothing to send →
 *       API_READY_FOR_CLAIM_PREPARATION. Refused → API_CONSOLE_UPLOAD_FAILED. Real cl-upload.
 *     responses:
 *       200:
 *         description: Started, or skipped because a prior run is still in progress
 *
 * /api/jobs/api-console-upload/release:
 *   post:
 *     tags: [jobs]
 *     summary: Manually clear a stuck api-console-upload lock
 *     responses:
 *       200:
 *         description: Lock cleared
 *
 * /api/jobs/api-console-barcode/run:
 *   post:
 *     tags: [jobs]
 *     summary: Start the api-console-barcode job (fire-and-forget) — barcodes of case-page uploads
 *     description: >
 *       For API_CONSOLE_BARCODE_PENDING and API_CONSOLE_BARCODE_MISSING cases, lists console scan API-{tpaCaseNumber}
 *       and waits until every upload api-console-upload sent has its barcode → API_READY_FOR_CLAIM_PREPARATION. None
 *       after CONSOLE_BARCODE_WAIT_MINUTES → API_CONSOLE_BARCODE_MISSING, still checked every run.
 *     responses:
 *       200:
 *         description: Started, or skipped because a prior run is still in progress
 *
 * /api/jobs/api-console-barcode/release:
 *   post:
 *     tags: [jobs]
 *     summary: Manually clear a stuck api-console-barcode lock
 *     responses:
 *       200:
 *         description: Lock cleared
 */
router.use('/api-console-upload', createJobRouter('api-console-upload', apiConsoleUploadService));
router.use('/api-console-barcode', createJobRouter('api-console-barcode', apiConsoleBarcodeService));

/**
 * @openapi
 * /api/jobs/api-claim-preparation/run:
 *   post:
 *     tags: [jobs]
 *     summary: Start the api-claim-preparation job (fire-and-forget) — API case workflow
 *     description: >
 *       For API_READY_FOR_CLAIM_PREPARATION cases, runs the email flow's own claim preparation (diagnosis
 *       and benefit picks, STP eligibility, CL_CLAIM_API payload) on the earlier jobs' outputs,
 *       and adds the claim's claimNo, IAS's TpaCaseNumber, barcode + suppBarcode1-5 and the API flags
 *       (isValidation / isCSR / isSuspense) — the IAS claim revision body. API_CLAIM_PAYLOAD_PREPARED. Real LLM
 *       calls, no IAS write. See docs/imp/day1/api-case-workflow.md section 6.6.
 *     responses:
 *       200:
 *         description: Started, or skipped because a prior run is still in progress
 *
 * /api/jobs/api-claim-preparation/release:
 *   post:
 *     tags: [jobs]
 *     summary: Manually clear a stuck api-claim-preparation lock
 *     responses:
 *       200:
 *         description: Lock cleared
 */
router.use('/api-claim-preparation', createJobRouter('api-claim-preparation', apiClaimPreparationService));

/**
 * @openapi
 * /api/jobs/api-claim-revision/run:
 *   post:
 *     tags: [jobs]
 *     summary: Start the api-claim-revision job (fire-and-forget) — API case workflow
 *     description: >
 *       For API_CLAIM_PAYLOAD_PREPARED cases, sends api-claim-preparation's payload to IAS
 *       POST /api/claim_revision. Success → API_CLAIM_REVISED (non-STP), API_AWAITING_CSR (STP), or API_CLAIM_SUSPENDED when documents
 *       were incomplete (isSuspense=Y); IAS success=false → API_CLAIM_REVISION_FAILED (not retried);
 *       a technical failure is retried next run. REAL IAS WRITE. See
 *       docs/imp/day1/api-case-workflow.md section 6.7.
 *     responses:
 *       200:
 *         description: Started, or skipped because a prior run is still in progress
 *
 * /api/jobs/api-claim-revision/release:
 *   post:
 *     tags: [jobs]
 *     summary: Manually clear a stuck api-claim-revision lock
 *     responses:
 *       200:
 *         description: Lock cleared
 */
router.use('/api-claim-revision', createJobRouter('api-claim-revision', apiClaimRevisionService));

/**
 * @openapi
 * /api/jobs/api-claim-stp/run:
 *   post:
 *     tags: [jobs]
 *     summary: Start the api-claim-stp job (fire-and-forget) — API case workflow, STP claims
 *     description: >
 *       For API_AWAITING_CSR cases (STP claims revised with documents complete), polls IAS claim
 *       status like the email flow's ias-claim-stp; once the settlement report exists, downloads it
 *       to CSR_UPLOAD_ROOT and asks api-email-sender to send it to the customer. API_CSR_SENT. Not
 *       ready yet is a normal wait. See docs/imp/day1/api-case-workflow.md section 6.8.
 *     responses:
 *       200:
 *         description: Started, or skipped because a prior run is still in progress
 *
 * /api/jobs/api-claim-stp/release:
 *   post:
 *     tags: [jobs]
 *     summary: Manually clear a stuck api-claim-stp lock
 *     responses:
 *       200:
 *         description: Lock cleared
 */
router.use('/api-claim-stp', createJobRouter('api-claim-stp', apiClaimStpService));

/**
 * @openapi
 * /api/jobs/ias-claim-approval/run:
 *   post:
 *     tags: [jobs]
 *     summary: Start the ias-claim-approval job (fire-and-forget) — non-STP claims, email and API, run by crontab
 *     description: >
 *       Not part of the pipelines: crontab calls it. For each non-STP claim waiting for JD3 (email CLAIM_CREATED,
 *       API API_CLAIM_REVISED), asks IAS claim status. Once the claim has its settlement row (CL_STATUS_FC with a
 *       CSR file), saves PAY_AMT / REJ_AMT on the case (payAmt, rejAmt) and moves it to CLAIM_APPROVED /
 *       API_CLAIM_APPROVED. A rejection is REJ_AMT above zero. It downloads the CSR and queues the customer email
 *       (CSR_REPORT), sent by the next pipeline run. Only cases created from CLAIM_APPROVAL_CREATED_FROM on; without
 *       that setting the job fails. Not approved yet is a normal wait; an IAS error leaves the case for the next run.
 *     responses:
 *       200:
 *         description: Started, or skipped because a prior run is still in progress
 *
 * /api/jobs/ias-claim-approval/release:
 *   post:
 *     tags: [jobs]
 *     summary: Manually clear a stuck ias-claim-approval lock
 *     responses:
 *       200:
 *         description: Lock cleared
 */
router.use('/ias-claim-approval', createJobRouter('ias-claim-approval', {
  run: async () => ({ email: await iasClaimApprovalService.run(), api: await apiClaimApprovalService.run() }),
}));

module.exports = router;
