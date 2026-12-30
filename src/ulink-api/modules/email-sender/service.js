const { sequelize, Sequelize, Case, ClaimRoute, EmailThread, EmailMessage, EmailTask, CaseEvent } = require('../../db/models');
const config = require('../../config');
const { getChannelAdapter } = require('../../channels');
const { render } = require('./templates');

const BLOCK_NAME = 'email-sender';

const CASE_EVENT_STATUS = {
  MISSING_DOCUMENTS: 'MISSING_DOCUMENT_EMAIL_SENT',
  DOCUMENT_COMPLETE_ACK: 'COMPLETE_ACK_EMAIL_SENT',
  CLAIM_CREATED_NOTIFICATION: 'CLAIM_CREATED_NOTIFICATION_SENT',
  MEMBER_VERIFY_ISSUE: 'MEMBER_VERIFY_ISSUE_EMAIL_SENT',
  CLAIM_SUBMIT_ISSUE: 'CLAIM_SUBMIT_ISSUE_EMAIL_SENT',
  SUBMISSION_NOT_RECOGNIZED: 'SUBMISSION_NOT_RECOGNIZED_EMAIL_SENT',
  CSR_REPORT: 'CSR_REPORT_EMAIL_SENT',
  DOCUMENTS_INCOMPLETE: 'DOCUMENTS_INCOMPLETE_EMAIL_SENT',
  CONSOLE_UPLOAD_ISSUE: 'CONSOLE_UPLOAD_ISSUE_EMAIL_SENT',
};

async function logEvent(transaction, { caseId, newStatus, reasonCode = null, message = null }) {
  await CaseEvent.create({ caseId, blockName: BLOCK_NAME, newStatus, reasonCode, message }, { transaction });
}

// SOP §11: member-verification's findings ("Member/policy mismatch", "Bank detail
// issue") are "hold and verify/escalate", never a direct customer request — unlike
// MISSING_DOCUMENTS, which SOP frames as "request [documents] from customer". So
// MEMBER_VERIFY_ISSUE goes to internal ops, not the case's own sender.
// CLAIM_APPROVAL_REVIEW (hand-over to JD3 for approval in IAS) and CLAIM_SUBMIT_ISSUE (a real
// IAS rejection — ops needs the actual reason, not a customer-safe placeholder) get the
// same treatment, same reasoning.
const INTERNAL_ONLY_TASK_TYPES = new Set(['MEMBER_VERIFY_ISSUE', 'CLAIM_APPROVAL_REVIEW', 'CLAIM_SUBMIT_ISSUE', 'DOCUMENTS_INCOMPLETE', 'CONSOLE_UPLOAD_ISSUE']);

/**
 * Fails loudly (task marked FAILED, retried per config.emailSender.maxAttempts) rather
 * than silently emailing nobody if INTERNAL_REVIEW_EMAIL isn't configured — a missing
 * config value for an internal-only task type is a deploy misconfiguration, not something
 * to swallow.
 */
function resolveRecipient(taskType, customerAddr) {
  if (!INTERNAL_ONLY_TASK_TYPES.has(taskType)) return customerAddr;
  if (!config.emailSender.internalReviewEmail) {
    throw new Error(`INTERNAL_REVIEW_EMAIL is not configured — required to send a ${taskType} notice`);
  }
  return config.emailSender.internalReviewEmail;
}

/**
 * The most recent inbound message across all of a case's threads — gives us the
 * recipient (its `from`) and the threading headers (`messageId`/`references`) for the
 * reply. A case normally has exactly one thread; this doesn't assume that.
 */
async function findLastInboundMessage(caseId) {
  const threads = await EmailThread.findAll({ where: { caseId }, attributes: ['id'] });
  const threadIds = threads.map((t) => t.id);
  if (threadIds.length === 0) return null;

  return EmailMessage.findOne({
    where: { threadId: { [Sequelize.Op.in]: threadIds }, direction: 'inbound' },
    order: [['receivedAt', 'DESC']],
  });
}

/**
 * Per-route CC recipient (ulink_claim_routes.cc_email), joined via Case.recognizedType ->
 * ClaimRoute.routeKey (set by claim-recognition when the case was first classified). A case
 * with no recognizedType, or a route with no cc_email set, just means no CC — never an error
 * that should block the send.
 */
async function findCcEmail(caseId) {
  const caseRecord = await Case.findByPk(caseId, { attributes: ['recognizedType'] });
  if (!caseRecord?.recognizedType) return null;

  const route = await ClaimRoute.findOne({ where: { routeKey: caseRecord.recognizedType }, attributes: ['ccEmail'] });
  return route?.ccEmail || null;
}

async function sendTask(task) {
  const lastInbound = await findLastInboundMessage(task.caseId);
  if (!lastInbound) {
    throw new Error(`Case ${task.caseId} has no inbound EmailMessage to reply to`);
  }

  const submission = {
    from: lastInbound.fromAddr,
    subject: lastInbound.subject,
    messageId: lastInbound.messageId,
    references: lastInbound.referencesHeader,
  };

  const rendered = render(task.taskType, task.payload);
  const subject = rendered.subject || (lastInbound.subject ? `Re: ${lastInbound.subject}` : null);
  const cc = await findCcEmail(task.caseId);
  const to = resolveRecipient(task.taskType, lastInbound.fromAddr);

  const { messageId } = await getChannelAdapter().sendReply(submission, {
    subject,
    bodyText: rendered.bodyText,
    cc,
    to,
    attachments: rendered.attachments,
    internal: INTERNAL_ONLY_TASK_TYPES.has(task.taskType), // Freshdesk: a private note on the ticket, not an email
  });

  await sequelize.transaction(async (transaction) => {
    const referencesHeader = [lastInbound.referencesHeader, lastInbound.messageId].filter(Boolean).join(' ') || null;

    const outboundMessage = await EmailMessage.create(
      {
        threadId: lastInbound.threadId,
        source: lastInbound.source,
        direction: 'outbound',
        messageId,
        inReplyTo: lastInbound.messageId,
        referencesHeader,
        fromAddr: config.smtp.fromAddr,
        toAddr: to,
        ccAddr: cc,
        subject,
        bodyText: rendered.bodyText,
        status: 'sent',
        receivedAt: new Date(),
      },
      { transaction }
    );

    await EmailTask.update(
      { status: 'SENT', sentAt: new Date(), emailMessageId: outboundMessage.id, attempts: task.attempts + 1 },
      { where: { id: task.id }, transaction }
    );

    await logEvent(transaction, { caseId: task.caseId, newStatus: CASE_EVENT_STATUS[task.taskType] || 'EMAIL_SENT' });
  });
}

// caseIds (the review lane): only the emails of these cases.
async function run({ taskTypes, caseIds = null } = {}) {
  if (caseIds && !caseIds.length) return { processed: 0, errors: [] };
  const tasks = await EmailTask.findAll({
    where: {
      status: 'PENDING',
      ...(taskTypes ? { taskType: { [Sequelize.Op.in]: taskTypes } } : {}),
      ...(caseIds ? { caseId: caseIds } : {}),
      // A closed case (modules/case-close) sends nothing: its emails wait, and go out only if a person reopens it.
      [Sequelize.Op.and]: Sequelize.literal(`NOT EXISTS (SELECT 1 FROM ulink_cases c WHERE c.id = "EmailTask"."case_id" AND c.current_status = 'CLOSED')`),
    },
    limit: config.emailSender.batchLimit,
    order: [['createdAt', 'ASC']],
  });

  const results = [];
  for (const task of tasks) {
    try {
      await sendTask(task);
      results.push({ taskId: task.id, caseId: task.caseId, ok: true });
    } catch (error) {
      const attempts = task.attempts + 1;
      const status = attempts >= config.emailSender.maxAttempts ? 'FAILED' : 'PENDING';
      await EmailTask.update({ attempts, status, lastError: error.message }, { where: { id: task.id } });
      results.push({ taskId: task.id, caseId: task.caseId, ok: false, error: error.message });
    }
  }

  const processed = results.filter((r) => r.ok).length;
  const errors = results.filter((r) => !r.ok).map(({ taskId, caseId, error }) => ({ taskId, caseId, error }));
  return { processed, errors };
}

module.exports = { run, sendTask, resolveRecipient };
