const { sequelize, Sequelize, Case, CaseEvent, ClaimRoute, EmailThread, EmailMessage, ApiCaseStep } = require('../../db/models');
const config = require('../../config');
const { getChannelAdapter } = require('../../channels');
const imapSmtpChannel = require('../../channels/imapSmtpChannel');
const { render, INTERNAL_SUBJECT_PREFIX } = require('../email-sender/templates');
const { getSettings, DOCUMENT_EMAIL_SKIPPED } = require('../settings/settings');
const { apiCaseView } = require('../api-pipeline/caseView');
const { newTicketFor } = require('../freshdesk-ticket-update/service');
const { OVERRIDE_AREAS } = require('../case-override/override');

// api-email-sender: sends the emails API case jobs ask for (docs/imp/day1/api-case-workflow.md 7.1).
//
//   input:  a DONE step whose output.email is { taskType, audience, payload, dedupeKey }
//           (api-material-download, api-member-verification, api-document-checking, api-reply-intake,
//           api-claim-revision, api-claim-stp, api-claim-approval)
//   output: { to, cc, subject, messageId, threadId }  or  { skipped: 'same as the last one sent' }
//
// Separate from the email pipeline's email-sender on purpose: that one sends every PENDING
// ulink_email_tasks row by replying in the case's inbound thread, which API cases don't have.
// This job never touches ulink_email_tasks, so neither sender can see the other's emails. It
// reuses what is safe to share: the same templates (same wording), the same channel adapter, and
// the same thread/message tables — so a customer's reply is matched to the API case by the
// existing header matching (reply routing: Phase 4).
//
// Every subject carries the tpaCaseNumber, so a reply can also be matched by subject when a mail
// client drops the reply headers.

const JOB = 'api-email-sender';
// case-review: a person released a held missing-documents email (POST /api/cases/:id/release-missing-documents).
const SOURCE_JOBS = ['api-material-download', 'api-member-verification', 'api-document-checking', 'api-reply-intake', 'api-claim-revision', 'api-claim-stp', 'api-claim-approval', 'case-review'];
const API_ROUTE_KEY = 'ayas_member_claim';

// Customer templates have no subject of their own (email cases reply under the customer's subject); API emails start
// their own thread, so they need one. One subject for every customer email, in the layout of an email claim ticket
// with API in place of the CRM number (owner, 2026-12-21). Each value from the claim form, then IAS member information,
// else empty: the first email can go out before either exists (no console images). No IAS claim number.
// view: apiCaseView of the case.
function subjectFor(rendered, caseRecord, view = {}) {
  const ref = `(Ref: ${caseRecord.tpaCaseNumber})`;
  if (rendered.subject) return `${rendered.subject} ${ref}`;
  const form = view.extractedFields || {};
  const ias = view.iasMemberInfoResponse?.payload || {};
  const values = [
    form.policy?.company_name || ias.policyholder?.POHO_NAME_1,
    form.policy?.policy_no || ias.policies?.[0]?.POCY_REF_NO,
    form.claimant?.claimant_name || ias.member?.MBR_LAST_NAME,
  ].map((value) => `[${String(value ?? '').trim()}]`);
  return `AYA SOMPO - API Reimbursement Claim Submission ${values.join(' ')} ${ref}`;
}

const subjectOf = async (rendered, caseRecord) => (rendered.subject ? subjectFor(rendered, caseRecord)
  : subjectFor(rendered, caseRecord, apiCaseView(await ApiCaseStep.findAll({ where: { caseId: caseRecord.id } }))));

const LOOKS_LIKE_EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const usable = (address) => (typeof address === 'string' && LOOKS_LIKE_EMAIL.test(address.trim()) ? address.trim() : null);

// The member's own address (setting apiMemberOwnEmail, owner 2026-12-16, API_TICKET_PLAN.md): the claim form first,
// then IAS member info. Null when neither is usable. view: apiCaseView, so a person's correction of the form counts.
function memberAddress(view) {
  return usable(view.extractedFields?.claimant?.email_address) || usable(view.iasMemberInfoResponse?.payload?.member?.EMAIL);
}

async function recipientFor(email, caseRecord) {
  if (email.audience === 'internal') {
    if (!config.emailSender.internalReviewEmail) throw new Error('INTERNAL_REVIEW_EMAIL is not configured');
    return config.emailSender.internalReviewEmail;
  }
  // A member address the conversation already used stays: a Freshdesk ticket keeps its requester, so a later
  // correction never moves a case to a second address (or a second ticket). The default address does not stay: an
  // email sent before the form was read (no console images) must not keep the case off the member's own address.
  const thread = await EmailThread.findOne({ where: { caseId: caseRecord.id }, order: [['createdAt', 'ASC']] });
  const earlier = thread && await EmailMessage.findOne({
    where: { threadId: thread.id, direction: 'outbound', subject: { [Sequelize.Op.notLike]: `${INTERNAL_SUBJECT_PREFIX}%` } },
    order: [['createdAt', 'ASC']],
  });
  if (earlier?.toAddr && earlier.toAddr !== config.apiEmail.customerEmail) return earlier.toAddr;
  if ((await getSettings()).apiMemberOwnEmail) {
    const own = memberAddress(apiCaseView(await ApiCaseStep.findAll({ where: { caseId: caseRecord.id } })));
    if (own) return own;
    await CaseEvent.create({ caseId: caseRecord.id, blockName: JOB, newStatus: 'API_MEMBER_EMAIL_DEFAULT', message: 'No member email address on the claim form or in IAS: the email goes to the default address (API_CASE_CUSTOMER_EMAIL)' });
  }
  if (!config.apiEmail.customerEmail) throw new Error('API_CASE_CUSTOMER_EMAIL is not configured');
  return config.apiEmail.customerEmail;
}

// DONE steps asking for an email that api-email-sender hasn't handled yet, oldest first.
// caseIds (the review lane): only the emails of these cases.
async function pendingRequests(caseIds = null) {
  return ApiCaseStep.findAll({
    where: {
      status: 'DONE',
      ...(caseIds ? { caseId: caseIds } : {}),
      job: SOURCE_JOBS,
      [Sequelize.Op.and]: [
        Sequelize.literal(`jsonb_typeof("ApiCaseStep"."output"->'email') = 'object'`),
        // A closed case (modules/case-close) sends nothing: its emails wait, and go out only if a person reopens it.
        Sequelize.literal(`NOT EXISTS (SELECT 1 FROM ulink_cases c WHERE c.id = "ApiCaseStep"."case_id" AND c.current_status = 'API_CLOSED')`),
        Sequelize.literal(`NOT EXISTS (SELECT 1 FROM ulink_api_case_steps sent
          WHERE sent.job = '${JOB}' AND sent.status = 'DONE'
          AND sent.input->>'sourceStepId' = "ApiCaseStep"."id"::text)`),
      ],
    },
    order: [['createdAt', 'ASC']],
    limit: config.apiEmail.batchLimit,
  });
}

// Same rule as the email flow (shared/emailTaskQueue.js): if the last email of this type for the
// case had the same dedupe key, it would say the same thing again — don't send it.
// Except a request to the customer who answered since (owner, 2026-12-29): a wrong document or a text leaves the same list
// open, and without it they hear nothing.
async function isRepeat(caseId, email) {
  const sent = await ApiCaseStep.findAll({ where: { caseId, job: JOB, status: 'DONE' }, order: [['createdAt', 'DESC']] });
  const last = sent.find((step) => step.input?.email?.taskType === email.taskType && !step.output?.skipped);
  if (!last || (last.input.email.dedupeKey ?? null) !== (email.dedupeKey ?? null)) return false;
  return email.taskType !== 'MISSING_DOCUMENTS' || !(await answeredSince(caseId, last.createdAt));
}

// A customer reply, or documents uploaded on the case page, after this time.
async function answeredSince(caseId, at) {
  const since = { [Sequelize.Op.gt]: at };
  if (await ApiCaseStep.findOne({ where: { caseId, job: 'case-upload', status: 'DONE', createdAt: since } })) return true;
  const threads = await EmailThread.findAll({ where: { caseId }, attributes: ['id'] });
  return Boolean(await EmailMessage.findOne({ where: { threadId: threads.map((t) => t.id), direction: 'inbound', receivedAt: since } }));
}

async function recordFailure(request, input, error) {
  const failed = await ApiCaseStep.findOne({
    where: { caseId: request.caseId, job: JOB, status: 'FAILED', [Sequelize.Op.and]: [Sequelize.literal(`input->>'sourceStepId' = '${request.id}'`)] },
  });
  const fields = { input, error: error.message, startedAt: new Date(), finishedAt: new Date() };
  return failed ? failed.update(fields) : ApiCaseStep.create({ caseId: request.caseId, job: JOB, status: 'FAILED', ...fields });
}

// The case's thread and the latest message of the conversation an email joins: customer emails the customer's side
// (their replies, our emails and drafts to them), internal emails the internal side. Never mixed, so a customer's mail
// app never gets a reply to an internal email it never received (S19).
// The address alone cannot tell the sides apart when the customer and the team share one (a test setup), so a team
// email is also known by its subject prefix (every internal template has it).
async function conversationOf(caseRecord, audience, to) {
  const thread = await EmailThread.findOne({ where: { caseId: caseRecord.id }, order: [['createdAt', 'ASC']] });
  const { Op } = Sequelize;
  const internal = { [Op.like]: `${INTERNAL_SUBJECT_PREFIX}%` };
  const conversation = audience === 'internal'
    ? { direction: 'outbound', toAddr: to, subject: internal }
    // NOT LIKE is not true on a null subject, so a customer email with none is named on its own.
    : { [Op.or]: [{ direction: 'inbound' }, { direction: 'outbound', toAddr: to, subject: { [Op.or]: [null, { [Op.notLike]: `${INTERNAL_SUBJECT_PREFIX}%` }] } }] };
  const last = thread && await EmailMessage.findOne({ where: { threadId: thread.id, ...conversation }, order: [['createdAt', 'DESC']] });
  return { thread, last };
}

// The case's Freshdesk ticket: the newest outbound fd-ticket: message of its thread, or null. On Freshdesk an API case
// gets a ticket only from a real email to the member (owner, 2026-12-21); ULINK opens none for a draft, a team notice or
// the settlement report. Once it has one, those go on it.
async function caseTicket(thread) {
  if (!thread || config.channel.driver !== 'freshdesk') return null;
  return EmailMessage.findOne({ where: { threadId: thread.id, direction: 'outbound', messageId: { [Sequelize.Op.like]: 'fd-ticket:%' } }, order: [['createdAt', 'DESC']] });
}

// A request to the customer held for a person (output.heldEmail, owner 2026-12-14, FRESHDESK_NOTES_PLAN.md Phase 3):
// a private note on the case's ticket when it has one. No ticket yet: the draft stays in ULINK (the case page shows it),
// because a new outbound ticket emails the member at once (dev test, 2026-12-21). Nobody is emailed. Once per holding
// step (the case event).
const DRAFT_SAVED = 'API_DRAFT_SAVED';
async function saveDraft(request, caseRecord) {
  const channel = getChannelAdapter();
  if (!channel.saveDraft) return;
  const thread = await EmailThread.findOne({ where: { caseId: caseRecord.id }, order: [['createdAt', 'ASC']] });
  const ticket = await caseTicket(thread);
  if (!ticket) return;
  const done = await CaseEvent.findOne({ where: { caseId: caseRecord.id, blockName: JOB, newStatus: DRAFT_SAVED, rawRef: String(request.id) } });
  if (done) return;
  const draft = request.output.heldEmail;
  const to = await recipientFor(draft, caseRecord);
  const rendered = render(draft.taskType, draft.payload);
  const subject = await subjectOf(rendered, caseRecord);
  const { messageId } = await channel.saveDraft({ messageId: ticket.messageId, references: null }, { to, subject, bodyText: rendered.bodyText });
  await sequelize.transaction(async (transaction) => {
    await EmailMessage.create({
      threadId: thread.id,
      direction: 'outbound',
      messageId,
      inReplyTo: ticket.messageId,
      referencesHeader: ticket.messageId,
      fromAddr: config.smtp.fromAddr,
      toAddr: to,
      subject,
      bodyText: rendered.bodyText,
      status: 'draft',
      receivedAt: new Date(),
    }, { transaction });
    await CaseEvent.create({ caseId: caseRecord.id, blockName: JOB, newStatus: DRAFT_SAVED, rawRef: String(request.id), message: `${draft.taskType} saved as a draft for the customer (${messageId}); sent when a person releases it` }, { transaction });
  });
}

// customerUnsent: an earlier customer email of this case failed in this run (it can be the one that opens the ticket).
async function send(request, { customerUnsent = false } = {}) {
  const { email } = request.output;
  const startedAt = new Date();

  const input = { sourceStepId: request.id, sourceJob: request.job, email };

  const caseRecord = await Case.findByPk(request.caseId, { attributes: ['id', 'claimNo', 'tpaCaseNumber'] });
  // The draft is only for the team to read on the ticket: the release sends heldEmail itself. A Freshdesk error must
  // never stop the team notice, or nobody hears that a request waits.
  if (request.output.heldEmail) {
    await saveDraft(request, caseRecord).catch((error) => CaseEvent.create({
      caseId: caseRecord.id, blockName: JOB, newStatus: 'API_DRAFT_NOT_SAVED', rawRef: String(request.id),
      message: `Draft for the customer not saved on Freshdesk: ${error.message}. The release still sends the request.`,
    }));
  }

  // Emailing the customer for documents is switched off: skipped for good, and the case history says so.
  if (email.taskType === 'MISSING_DOCUMENTS' && (await getSettings()).emailCustomerForDocuments === false) {
    await sequelize.transaction(async (transaction) => {
      await ApiCaseStep.create({ caseId: request.caseId, job: JOB, status: 'DONE', input, output: { skipped: 'customer document emails switched off' }, startedAt, finishedAt: new Date() }, { transaction });
      await CaseEvent.create({ caseId: request.caseId, blockName: JOB, newStatus: 'API_EMAIL_NOT_SENT', message: DOCUMENT_EMAIL_SKIPPED }, { transaction });
    });
    return 'skipped';
  }

  // A person overrode the document check after this request was written: nothing is needed from the customer any more.
  if (email.taskType === 'MISSING_DOCUMENTS') {
    const overrides = await ApiCaseStep.findAll({ where: { caseId: request.caseId, job: 'case-override', status: 'DONE' } });
    if (overrides.some((o) => OVERRIDE_AREAS[o.output?.from] === 'documents' && new Date(o.createdAt) > new Date(request.createdAt))) {
      await ApiCaseStep.create({ caseId: request.caseId, job: JOB, status: 'DONE', input, output: { skipped: 'the document check was overridden after this request' }, startedAt, finishedAt: new Date() });
      return 'skipped';
    }
  }

  // A released request keeps the repeat check: the same list or the same no-documents request is not sent twice, unless
  // the customer answered since. A reminder has its own key (reply:<message>).
  if (await isRepeat(request.caseId, email)) {
    await ApiCaseStep.create({ caseId: request.caseId, job: JOB, status: 'DONE', input, output: { skipped: 'same as the last one sent' }, startedAt, finishedAt: new Date() });
    return 'skipped';
  }

  const rendered = render(email.taskType, email.payload);
  const to = await recipientFor(email, caseRecord);
  const route = await ClaimRoute.findOne({ where: { routeKey: API_ROUTE_KEY }, attributes: ['ccEmail'] });
  const cc = route?.ccEmail || null;
  const subject = await subjectOf(rendered, caseRecord);

  // First API email for the case starts its thread; later ones reply to the latest message of the same conversation
  // (conversationOf). Long threads work: each reply extends the References chain.
  const { thread, last } = await conversationOf(caseRecord, email.audience, to);

  // Team notices and the settlement report never open a ticket (API_MEMBER_REPLY_PLAN.md decision 3): on the case's
  // ticket when it has one (a private note, or a reply to the member), else by SMTP (owner, 2026-12-21).
  const internal = email.audience === 'internal';
  const offTicket = internal || email.taskType === 'CSR_REPORT';
  const ticket = offTicket ? await caseTicket(thread) : null;
  // No ticket and team emails switched off: nothing is sent. If the customer's email just failed, the notice waits for
  // it, so the summary still reaches the ticket that email opens.
  if (internal && !ticket && !(await getSettings()).emailTeamForApiCases) {
    if (customerUnsent) return 'waiting';
    await ApiCaseStep.create({ caseId: request.caseId, job: JOB, status: 'DONE', input, output: { skipped: 'team emails for API cases switched off, and the case has no Freshdesk ticket' }, startedAt, finishedAt: new Date() });
    return 'skipped';
  }
  const sender = ticket || !offTicket ? getChannelAdapter() : imapSmtpChannel;
  // A Freshdesk id (fd-ticket:N / fd-conv:N) is no Message-ID: an SMTP email after one starts its own chain.
  const replyTo = ticket || (sender === imapSmtpChannel && /^fd-/.test(last?.messageId || '') ? null : last);
  // A customer email can open the case's ticket: Freshdesk then gets the ticket's fields with it.
  const newTicket = !offTicket && config.channel.driver === 'freshdesk'
    ? newTicketFor(caseRecord, await ApiCaseStep.findAll({ where: { caseId: caseRecord.id } })) : null;
  const { messageId } = await sender.sendReply(
    { messageId: replyTo?.messageId || null, references: replyTo?.referencesHeader || null },
    { to, cc, subject, bodyText: rendered.bodyText, attachments: rendered.attachments, ...(ticket && internal && { internal: true }), ...(newTicket && { newTicket }) }
  );

  await sequelize.transaction(async (transaction) => {
    const threadId = thread
      ? thread.id
      : (await EmailThread.create({ caseId: caseRecord.id, subjectHint: subject, firstMessageId: messageId }, { transaction })).id;
    await EmailMessage.create({
      threadId,
      direction: 'outbound',
      messageId,
      inReplyTo: replyTo?.messageId || null,
      referencesHeader: [replyTo?.referencesHeader, replyTo?.messageId].filter(Boolean).join(' ') || null,
      fromAddr: sender === imapSmtpChannel ? config.smtp.user : config.smtp.fromAddr,
      toAddr: to,
      ccAddr: cc,
      subject,
      bodyText: rendered.bodyText,
      status: 'sent',
      receivedAt: new Date(),
    }, { transaction });
    await ApiCaseStep.create({
      caseId: caseRecord.id, job: JOB, status: 'DONE', input, output: { to, cc, subject, messageId, threadId }, startedAt, finishedAt: new Date(),
    }, { transaction });
    await CaseEvent.create({ caseId: caseRecord.id, blockName: JOB, newStatus: 'API_EMAIL_SENT', message: `${email.taskType} sent to ${to}` }, { transaction });
  });
  return 'sent';
}

async function run({ caseIds = null } = {}) {
  const summary = { sent: 0, skipped: 0, errors: [] };
  if (caseIds && !caseIds.length) return summary;
  const customerUnsent = new Set();
  for (const request of await pendingRequests(caseIds)) {
    try {
      const result = await send(request, { customerUnsent: customerUnsent.has(request.caseId) });
      if (result !== 'waiting') summary[result] += 1;
    } catch (error) {
      // Not sent (SMTP, missing config, ...): recorded, and the request is retried next run.
      if (request.output.email.audience === 'customer') customerUnsent.add(request.caseId);
      await recordFailure(request, { sourceStepId: request.id, sourceJob: request.job, email: request.output.email }, error).catch(() => {});
      summary.errors.push({ caseId: request.caseId, sourceStepId: request.id, error: error.message });
    }
  }
  return summary;
}

module.exports = { run, subjectFor, memberAddress };
