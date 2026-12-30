const { sequelize, Case, EmailThread, EmailMessage, EmailAttachment, CaseEvent } = require('../../db/models');
const config = require('../../config');
const { getStorageAdapter } = require('../../storage');
const { getChannelAdapter } = require('../../channels');
const freshdesk = require('../../channels/freshdeskClient');
const { matchOrCreateThread } = require('./threadMatcher');
const { queueDocumentsIncompleteEmail, missingDocumentItems } = require('../document-checking/service');
const { datePathSegments } = require('../shared/datePathSegments');
const { extractEmailBodyLinkedDocumentUrls, fetchLinkedDocument } = require('../claim-recognition/linkedDocuments');
const logger = require('../../utils/logger');
const { getSettings } = require('../settings/settings');

const BLOCK_NAME = 'email-intake';

// Statuses where the case is genuinely waiting on the customer (or hasn't been through any
// job yet) — a new inbound attachment here is exactly the resubmission the pipeline is
// waiting for, so it's safe to reset back to READY_FOR_DOCUMENT_READING and reprocess from
// scratch. Deliberately excludes every status from RECOGNIZED onward (READY_FOR_DOCUMENT_CHECKING,
// MEMBER_VERIFIED, CLAIM_PAYLOAD_PREPARED, CLAIM_CREATED, CLAIM_SUBMIT_FAILED, ...) — those
// represent real progress (a real IAS member lookup, a real prepared/submitted claim
// payload), and a stray attachment-bearing reply landing on that same thread later must not
// silently wipe extractedFields and re-run everything, especially post-CLAIM_CREATED where a
// real, non-idempotent claim already exists in IAS. Use POST /api/dev/cases/reset to
// reprocess one of those manually if a case genuinely needs it.
const AWAITING_CUSTOMER_STATUSES = [
  'EMAIL_RECEIVED',
  'ATTACHMENTS_STORED',
  'READY_FOR_DOCUMENT_READING',
  'NOT_RECOGNIZED',
  'MANUAL_REVIEW',
  'INCOMPLETE',
  // Held for review (switch): the customer may still send more documents on their own.
  'DOCUMENTS_REVIEW',
  'MEMBER_REVIEW_REQUIRED',
];

// Real scenario, not hypothetical (verified 2026-08-24): a customer replies believing
// they attached the requested document, but the attachment never actually made it into
// the raw email (a Gmail send race, a slow upload, etc.) — mailparser correctly finds
// zero attachments, no reprocessing happens (nothing changed), and without this the
// customer is left silently waiting on a case that will never move. Scoped to INCOMPLETE
// only for now, not MEMBER_REVIEW_REQUIRED — document-checking's issues[] is a ready-to-
// reuse array; member-verification's is a single reasonCode-derived line that would need
// its own rebuild logic. Add MEMBER_REVIEW_REQUIRED here once that's worth doing too.
const NO_ATTACHMENT_REMINDER_STATUSES = ['INCOMPLETE'];

async function logEvent(transaction, { caseId, prevStatus = null, newStatus, reasonCode = null, message = null }) {
  await CaseEvent.create({ caseId, blockName: BLOCK_NAME, prevStatus, newStatus, reasonCode, message }, { transaction });
}

/**
 * Shards by the email's received date (not ingestion time — a delayed or
 * reprocessed run should still file under when the email actually arrived)
 * and by the DB message id (channel-agnostic, unlike the channel's own
 * externalId) so the layout stays meaningful once Freshdesk is added.
 */
function attachmentStorageKey({ caseId, messageId, receivedAt, filename, index }) {
  const safeName = String(filename || `attachment-${index}`).replace(/[^\w.-]+/g, '_');
  return `${datePathSegments(receivedAt)}/${caseId}/${messageId}/${index}-${safeName}`;
}

/**
 * Business logic only — takes the channel-agnostic Submission shape (see
 * channels/index.js) and never touches IMAP/Freshdesk-specific fields.
 */
// repliesOnly (the API pipeline's read while email cases are off, API_MEMBER_REPLY_PLAN.md Phase 2): only a reply that
// joins an API case is stored. Anything else (a new claim email, a reply to an email case) is left for the email
// pipeline: nothing stored, no case made, and on IMAP the message stays unseen (leaveUnseen).
async function persistSubmission(submission, { repliesOnly = false } = {}) {
  const storage = getStorageAdapter();

  return sequelize.transaction(async (transaction) => {
    // Dedupe check runs FIRST, before any thread/case matching — a case
    // reprocessed for recovery/replay must be a clean no-op, not leak an
    // orphaned Case + EmailThread every time it's re-run. matchOrCreateThread
    // unconditionally creates a new Case when it can't correlate via
    // In-Reply-To/References (true for the first email in any thread), so it
    // must never run for a submission that's already stored.
    const existing = await EmailMessage.findOne({
      where: { source: submission.source, externalId: submission.externalId },
      include: [{ model: EmailThread }],
      transaction,
    });

    if (existing) {
      return { caseId: existing.EmailThread.caseId, skipped: true };
    }

    const match = await matchOrCreateThread(transaction, {
      inReplyTo: submission.inReplyTo,
      references: submission.references,
      subjectHint: submission.subject,
      firstMessageId: submission.messageId,
      from: submission.from,
    }, { create: !repliesOnly });
    if (repliesOnly && (!match || (await Case.findByPk(match.caseId, { attributes: ['source'], transaction }))?.source !== 'API')) {
      return { skipped: 'not a reply to an API case', leaveUnseen: true };
    }
    const { threadId, caseId } = match;

    const emailMessage = await EmailMessage.create(
      {
        threadId,
        source: submission.source,
        externalId: submission.externalId,
        direction: submission.direction,
        messageId: submission.messageId,
        inReplyTo: submission.inReplyTo,
        referencesHeader: submission.references,
        fromAddr: submission.from,
        toAddr: submission.to,
        ccAddr: submission.cc,
        subject: submission.subject,
        bodyText: submission.bodyText,
        bodyHtml: submission.bodyHtml,
        status: submission.direction === 'inbound' ? 'received' : null,
        receivedAt: submission.receivedAt,
        rawSizeBytes: submission.rawSizeBytes,
      },
      { transaction }
    );

    await logEvent(transaction, { caseId, newStatus: 'EMAIL_RECEIVED', message: 'Email stored' });

    let storedCount = 0;
    for (let i = 0; i < submission.attachments.length; i += 1) {
      const attachment = submission.attachments[i];
      const key = attachmentStorageKey({
        caseId,
        messageId: emailMessage.id,
        receivedAt: submission.receivedAt,
        filename: attachment.filename,
        index: i,
      });
      const { storageRef } = await storage.put(key, attachment.content);
      await EmailAttachment.create(
        {
          messageId: emailMessage.id,
          storageRef,
          originalFilename: attachment.filename,
          contentType: attachment.contentType,
          sizeBytes: attachment.sizeBytes,
        },
        { transaction }
      );
      storedCount += 1;
    }

    // Some real submissions have no MIME attachments at all — the claim documents are only
    // referenced as links in the HTML body (verified against a real sample: a "File
    // Attachments Link:" section, no embedded files). Not an either/or with the loop
    // above — an email could have one real attachment plus another linked in the body, so
    // this always runs when bodyHtml is present, regardless of storedCount so far. Each
    // successfully fetched link becomes its own EmailAttachment (sourceUrl set, same
    // "fetched from a link" convention claim-recognition's transcribeLinkedDocuments
    // already uses for the PDF-embedded-link case) and counts toward storedCount, so the
    // existing "storedCount > 0 -> advance to READY_FOR_DOCUMENT_READING" logic below
    // covers this path with no new branching.
    if (submission.bodyHtml) {
      const bodyLinkUrls = extractEmailBodyLinkedDocumentUrls(submission.bodyHtml, config.linkedDocuments.allowedHosts);
      for (let i = 0; i < bodyLinkUrls.length; i += 1) {
        const url = bodyLinkUrls[i];
        let fetched;
        try {
          fetched = await fetchLinkedDocument(url, {
            timeoutMs: config.linkedDocuments.timeoutMs,
            maxBytes: config.linkedDocuments.maxBytes,
          });
        } catch (error) {
          // One bad link must not fail the whole submission — other real attachments and
          // other body links in the same email still need to be stored.
          logger.warn('email-intake: failed to fetch body-linked document', { caseId, url, error: error.message });
          continue;
        }

        const urlFilename = decodeURIComponent(url.split('/').pop() || '').split('?')[0];
        const filename = urlFilename || `linked-${i}${fetched.ext}`;
        const key = attachmentStorageKey({
          caseId,
          messageId: emailMessage.id,
          receivedAt: submission.receivedAt,
          filename,
          index: submission.attachments.length + i,
        });
        const { storageRef } = await storage.put(key, fetched.buffer);
        await EmailAttachment.create(
          {
            messageId: emailMessage.id,
            storageRef,
            originalFilename: filename,
            contentType: fetched.contentType,
            sizeBytes: fetched.buffer.length,
            sourceUrl: url,
          },
          { transaction }
        );
        storedCount += 1;
      }
    }

    if (storedCount > 0) {
      const caseBeforeAttachments = await Case.findByPk(caseId, { attributes: ['currentStatus'], transaction });
      const prevStatus = caseBeforeAttachments.currentStatus;

      await logEvent(transaction, {
        caseId,
        prevStatus,
        newStatus: 'ATTACHMENTS_STORED',
        message: `${storedCount} attachment(s) stored`,
      });

      if (AWAITING_CUSTOMER_STATUSES.includes(prevStatus)) {
        await logEvent(transaction, { caseId, prevStatus: 'ATTACHMENTS_STORED', newStatus: 'READY_FOR_DOCUMENT_READING' });
        await Case.update({ currentStatus: 'READY_FOR_DOCUMENT_READING' }, { where: { id: caseId }, transaction });
      } else {
        await logEvent(transaction, {
          caseId,
          prevStatus,
          newStatus: prevStatus,
          reasonCode: 'ATTACHMENT_ON_NON_AWAITING_STATUS',
          message: `New attachment(s) arrived on a case already at '${prevStatus}' — not an awaiting-customer status, so not auto-reprocessed. Use POST /api/dev/cases/reset to reprocess manually if needed.`,
        });
      }
    } else if (submission.direction === 'inbound') {
      await queueNoAttachmentReminder(transaction, caseId, emailMessage.id);
    }

    return { caseId, attachmentsStored: storedCount, ...(submission.direction === 'inbound' && !match.isNewCase ? { replyId: emailMessage.id } : {}) };
  });
}

/**
 * See NO_ATTACHMENT_REMINDER_STATUSES' comment for why this exists. The reminder repeats the same still-outstanding
 * list, and like every further-documents request it waits for a person (owner, 2026-12-14, FRESHDESK_NOTES_PLAN.md):
 * the case goes back to DOCUMENTS_REVIEW and the team is told (their note carries the draft). The release sends it.
 * Keyed on the triggering inbound message's id, so each new no-attachment reply tells the team once.
 */
async function queueNoAttachmentReminder(transaction, caseId, triggeringMessageId) {
  const caseRecord = await Case.findByPk(caseId, { transaction });
  if (!NO_ATTACHMENT_REMINDER_STATUSES.includes(caseRecord.currentStatus)) return;

  const result = caseRecord.documentCheckResult;
  // The reviewer's own lines count too: the customer can be asked for those alone.
  if (!Array.isArray(result?.issues) || missingDocumentItems(result).length === 0) return;

  const held = ['the customer replied without new documents; the reminder waits for you'];
  await Case.update({ currentStatus: 'DOCUMENTS_REVIEW' }, { where: { id: caseId }, transaction });
  await logEvent(transaction, {
    caseId, prevStatus: caseRecord.currentStatus, newStatus: 'DOCUMENTS_REVIEW', reasonCode: 'REMINDER_HELD',
    message: 'The customer replied without new documents; the reminder waits for a person',
  });
  await queueDocumentsIncompleteEmail(transaction, caseRecord, result, { status: 'DOCUMENTS_REVIEW', held, dedupeKey: `held|reply:${triggeringMessageId}` });
}

// Why there is no mailbox to read here, or null (SYSTEM_4 E4-02 — API-only go-live has no inbox): the IMAP driver
// with no IMAP_HOST, or *Read the mailbox* switched off on the System settings page. The pipelines skip this step on
// it (modules/pipeline/service.js); a direct /run says so instead of failing on a connection error.
async function notConfiguredReason() {
  if (config.channel.driver === 'imap_smtp' && !config.imap.host) return 'inbox not configured (IMAP_HOST is empty)';
  if (config.channel.driver === 'freshdesk' && !freshdesk.isConfigured()) {
    return 'inbox not configured (FRESHDESK_DOMAIN or FRESHDESK_API_KEY is empty)';
  }
  if (!(await getSettings()).mailboxEnabled) return 'mailbox switched off (System settings)';
  return null;
}

async function run({ repliesOnly = false } = {}) {
  const notConfigured = await notConfiguredReason();
  if (notConfigured) throw new Error(`email-intake: ${notConfigured}`);
  const startedAt = Date.now();
  const results = await getChannelAdapter().fetchNewSubmissions((submission) => persistSubmission(submission, { repliesOnly }));
  // After every email is stored, so a slow AI call holds up none of them (Phase 5, owner 2026-12-29). Required here:
  // reply-reading loads the case request modules, which load the API jobs.
  const replyIds = results.filter((r) => r.ok && r.replyId).map((r) => r.replyId);
  // The AI gets what is left of the pipeline's limit for this step, less 30 s, so the step never fails because of it.
  const msLeft = config.pipeline.stepTimeoutMs - (Date.now() - startedAt) - 30_000;
  if (replyIds.length) await require('../reply-reading/service').readReplies(replyIds, msLeft);
  const left = results.filter((r) => r.ok && r.leaveUnseen).length;
  // New tickets the email policy list keeps out (Freshdesk): they never become cases, so the summary names them.
  const skippedPolicyTickets = results.filter((r) => r.policySkipped).map(({ ticketId, subject, reason }) => ({ ticketId, subject, reason }));
  const processed = results.filter((r) => r.ok && !r.policySkipped).length - left;
  const errors = results.filter((r) => !r.ok).map((r) => ({ externalId: r.externalId, error: r.error }));
  return repliesOnly ? { processed, leftForEmailPipeline: left, skippedPolicyTickets, errors } : { processed, skippedPolicyTickets, errors };
}

module.exports = { AWAITING_CUSTOMER_STATUSES, run, notConfiguredReason, persistSubmission };
