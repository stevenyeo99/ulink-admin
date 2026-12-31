const { Op, col } = require('sequelize');
const { Case, CaseEvent, EmailThread, EmailMessage, ApiCaseStep } = require('../../db/models');
const { apiCaseView } = require('../api-pipeline/caseView');
const config = require('../../config');
const freshdesk = require('../../channels/freshdeskClient');
const { updateTicket } = require('../../channels/freshdeskChannel');
const { todayInIasTimezone } = require('../shared/iasDates');

/**
 * freshdesk-ticket-update: shows an email case's progress on its Freshdesk ticket, as the ticket status, type and
 * custom fields (Rules in docs/imp/CR/SYSTEM_6/freshdesk/FRESHDESK_TICKET_UPDATE_PLAN.md). Email cases, and API cases that
 * have a ticket (API_TICKET_PLAN.md Phase 2). Runs once at the end of each pipeline run, for that pipeline's cases
 * (modules/pipeline/service.js).
 * Fields and type are compared with the live ticket, so a repeat run changes nothing. A status is sent once each time
 * the case reaches it, and the send is recorded as a case event: a status that Ops set by hand later stays
 * (owner, 2026-12-14). No database column is needed.
 */

const BLOCK_NAME = 'freshdesk-ticket-update';

// A case that changed in this window is looked at again on every run.
const LOOKBACK_MS = 24 * 60 * 60 * 1000;

// Case status -> Freshdesk status (names as in ULINK production). Any other case status leaves the ticket status as
// it is: Freshdesk sets Open on a new ticket, and Ops' own statuses stay (owner, 2026-12-14).
const TICKET_STATUS = {
  MEMBER_REVIEW_REQUIRED: 'JD2-Voided',
  INCOMPLETE: 'JD1-Pending Doc',
  CLAIM_CREATED: 'JD2-Pending Approval',
  CSR_SENT: 'JD3-Approved',
  // Non-STP: JD3 approved it in IAS (ias-claim-approval, run by crontab).
  CLAIM_APPROVED: 'JD3-Approved',
};

// API case status -> Freshdesk status (owner, 2026-12-16, API_TICKET_PLAN.md). Any other status leaves the ticket as it is.
const API_TICKET_STATUS = {
  API_INCOMPLETE: 'JD1-Pending Doc',
  // Revised in IAS with suspense: still waiting for the member's documents.
  API_CLAIM_SUSPENDED: 'JD1-Pending Doc',
  API_CLAIM_REVISED: 'JD2-Pending Approval',
  API_CSR_SENT: 'JD3-Approved',
  API_CLAIM_APPROVED: 'JD3-Approved',
};

// IAS paid nothing (payAmt 0): a full rejection, in place of the status above. STP: from the submit or revise answer;
// non-STP: from Get Claim Status once JD3 decided (owner, 2026-12-21). No amount yet (null) keeps the status above.
const REJECTED = 'JD3-Rejected';

// Before recognition, or not a claim: the ticket gets no type and no fields.
// An API case is not a claim yet until recognition read it (no recognizedType): API_REQUEST_REVIEW and API_NO_DOCUMENTS
// come before the reading when the console has no images, and the no-documents request can open the ticket.
const NOT_A_CLAIM_YET = ['EMAIL_RECEIVED', 'ATTACHMENTS_STORED', 'READY_FOR_DOCUMENT_READING', 'NOT_RECOGNIZED', 'MANUAL_REVIEW',
  'API_MANUAL_REVIEW',
  'CLOSED', 'API_CLOSED']; // closed by a person (modules/case-close): the ticket stays as it is
const notAClaimYet = (c) => NOT_A_CLAIM_YET.includes(c.currentStatus) || (c.source === 'API' && !c.recognizedType);

const STPAI = 'STPAI';
const DENTAL_OR_VISION = { DT: 'Dental Claim', VS: 'Vision Claim' };

// A date as Freshdesk takes it: YYYY-MM-DD, in Myanmar time like the rest of ULINK's dates.
const dateOf = (value) => (value ? todayInIasTimezone(new Date(value)) : null);

// Individual or group policy: IAS's policy holder type, saved by member verification. Only POHO_TYPE_I is
// individual; group (G), employee (E) and any other type follow the group rule (owner, 2026-12-14).
const holderType = (c) => c.iasMemberInfoResponse?.payload?.policyholder?.SCMA_OID_POHO_TYPE;
const isIndividual = (c) => holderType(c) === 'POHO_TYPE_I';

function rounded(value) {
  const number = Number(value);
  return value != null && value !== '' && Number.isFinite(number) ? Math.round(number) : null;
}

// The barcode the console made last (the IAS claim's main barcode is the first one, shared/barcodeFields.js).
const newestBarcode = (barcodes) => [...(barcodes || [])].filter((b) => b.barcodeId)
  .sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt))).pop()?.barcodeId ?? null;

// Fields that ULINK production makes mandatory for agents, with the value for a ticket that has none (owner, 2026-12-31).
// Freshdesk refuses every update of a ticket while one of them is empty (UAT ticket 43: No of Documents, which has no
// value before the console upload). Sent only while the ticket's field is empty, so a value that Ops typed stays; the
// real value replaces the placeholder once it is known.
const WHEN_EMPTY = {
  cf_log_amount: '0',
  cf_console_barcode: 'NA',
  cf_company_name: 'NA',
  cf_member_name: 'NA',
  cf_policy_number: 'NA',
  cf_claimant_name: 'NA',
  cf_no_of_documents: 0,
  cf_claim_amount: 0,
};

// A ticket ULINK opens itself (an API request to the member) needs every mandatory field at once, or production can refuse
// it and the member gets no email (owner, 2026-12-31). Case Uploaded By is mandatory too, but Freshdesk does not ask for
// it on an update, so an email ticket gets it at the real upload. It stays STPAI on an API ticket.
const NEW_TICKET = { ...WHEN_EMPTY, cf_case_uploaded_by: STPAI };
const TICKET_TYPE = 'Claim Submission';

// The ticket's custom fields: name -> value for this case. A null value is not sent. A new property is one row here
// (and the field in Freshdesk, scripts/freshdeskTicketFields.json). Names match ULINK production.
const FIELDS = {
  // Names from the claim form; IAS only says individual or group. Individual: Company Name AYAS, Policy Holder Name
  // the holder. Group: both the company name. No IAS type yet: both empty.
  cf_company_name: (c) => (!holderType(c) ? null : isIndividual(c) ? 'AYAS' : c.extractedFields?.policy?.company_name),
  cf_member_name: (c) => (!holderType(c) ? null
    : isIndividual(c) ? c.extractedFields?.policy?.policy_holder_name : c.extractedFields?.policy?.company_name),
  cf_policy_number: (c) => c.extractedFields?.policy?.policy_no,
  cf_ayasompo_case_number: (c) => c.extractedFields?.claim?.insurer_case_number,
  cf_ayasompo_claim_number: (c) => c.extractedFields?.policy?.issue_no,
  cf_claimant_name: (c) => c.extractedFields?.claimant?.claimant_name,
  cf_name_of_the_bank: (c) => c.extractedFields?.bank?.bank_name,
  cf_name_of_bank_account_holder: (c) => c.extractedFields?.bank?.bank_account_name,
  cf_bank_account_number: (c) => c.extractedFields?.bank?.bank_account_number,
  cf_claim_amount: (c) => rounded(c.extractedFields?.claim?.total_claim_amount),
  // What IAS paid (PAY_AMT, Case.payAmt): an STP claim from its submit answer, a non-STP claim once JD3 approved it
  // in IAS (ias-claim-approval). Empty until then.
  cf_approved_claim_amount: (c) => rounded(c.payAmt),
  cf_claim_submitted_date: (c, facts) => dateOf(facts.receivedAt),
  cf_complete_claim_date: (c, facts) => dateOf(facts.completedAt),
  // The benefit type sent to IAS, not the document check's guess, which missed a dental claim (claim 2612220001; owner,
  // 2026-12-22). Empty until IAS answered. One dental or vision voucher is enough; None
  // only when every voucher has another type (an unsure pick goes to IAS with no type: unknown, so empty).
  cf_dental_or_vision: (c) => {
    if (!c.iasClaimResult || !c.iasClaimPayload) return null;
    const types = (c.iasClaimPayload.Items || []).map((item) => item.BenefitType);
    const found = types.find((type) => DENTAL_OR_VISION[type]);
    if (found) return DENTAL_OR_VISION[found];
    return types.length && types.every(Boolean) ? 'None' : null;
  },
  cf_no_of_documents: (c) => c.consoleUploadResult?.pageCount,
  cf_claims_uploaded_date: (c) => dateOf(c.consoleUploadResult?.completedAt),
  cf_case_uploaded_by: (c) => (c.consoleUploadResult ? STPAI : null),
  // The folder upload method has one barcode of our own, on the case.
  cf_console_barcode: (c) => newestBarcode(c.consoleUploadResult?.barcodes) ?? c.consoleBarcode,
  cf_claim_number: (c) => c.claimNo,
  cf_case_done_by: (c) => (c.claimNo ? STPAI : null),
  // Every approved claim: STP (CSR_SENT) and non-STP once JD3 approved it in IAS (CLAIM_APPROVED) (owner, 2026-12-15).
  cf_case_approved_by: (c) => (['CSR_SENT', 'CLAIM_APPROVED'].includes(c.currentStatus) ? STPAI : null),
};

// API cases: the email rules, except where an email meaning does not carry over (owner, 2026-12-16). The claim number
// exists from intake, so Case Done By waits for the IAS revision. ULINK uploads nothing to the console.
const API_DONE = ['API_CLAIM_REVISED', 'API_AWAITING_CSR', 'API_CSR_SENT', 'API_CLAIM_APPROVED'];
const API_FIELDS = {
  ...FIELDS,
  cf_ayasompo_case_number: (c) => c.tpaCaseNumber,
  cf_claim_submitted_date: (c, facts) => facts.submittedDate,
  cf_no_of_documents: (c, facts) => facts.pageCount,
  cf_claims_uploaded_date: () => null,
  cf_case_uploaded_by: () => null,
  cf_console_barcode: (c, facts) => facts.barcode,
  cf_case_done_by: (c) => (API_DONE.includes(c.currentStatus) ? STPAI : null),
  cf_case_approved_by: (c) => (['API_CSR_SENT', 'API_CLAIM_APPROVED'].includes(c.currentStatus) ? STPAI : null),
};

/**
 * What the ticket must show for this case: { status, type, fields, whenEmpty } (whenEmpty: fields sent only while empty).
 * facts: what the case row does not hold, read with it: receivedAt (the ticket's first email), completedAt (the
 * first MEMBER_VERIFIED event, all document checks passed; API: the first API_DOCUMENTS_VERIFIED) and statusSent (this
 * step already sent the ticket status for the case's current status). API only: submittedDate (IAS crtDate),
 * pageCount (console pages downloaded) and barcode (the newest console barcode). An API caseRecord carries its job outputs (apiCaseView) on the row's names.
 */
function ticketUpdateFor(caseRecord, facts = {}) {
  if (notAClaimYet(caseRecord)) return { status: null, type: null, fields: {} };
  const api = caseRecord.source === 'API';
  const mapped = (api ? API_TICKET_STATUS : TICKET_STATUS)[caseRecord.currentStatus] || null;
  return {
    status: facts.statusSent || !mapped ? null : rounded(caseRecord.payAmt) === 0 ? REJECTED : mapped,
    type: TICKET_TYPE,
    fields: Object.fromEntries(Object.entries(api ? API_FIELDS : FIELDS).map(([name, value]) => [name, value(caseRecord, facts) ?? null])),
    whenEmpty: WHEN_EMPTY,
  };
}

// What an API case's job steps say beyond the case row. own: its DONE steps.
function apiFacts(own) {
  // crtDate is IAS's own (Myanmar) time with no zone: its date part is the date.
  const crtDate = own.find((step) => step.job === 'api-claim-intake')?.output?.crtDate;
  // Each download lists every console submission of the case, with its image count (expected): the latest is the total.
  const download = own.filter((step) => step.job === 'api-material-download' && Array.isArray(step.output?.documents))
    .sort((a, b) => a.createdAt - b.createdAt).pop();
  // The console's own submissions, and the case-page uploads sent there.
  const barcodes = own.flatMap((step) => (step.job === 'api-material-download' ? step.output?.documents
    : step.job === 'api-console-barcode' ? step.output?.barcodes : null) || []);
  return {
    submittedDate: typeof crtDate === 'string' ? crtDate.slice(0, 10) : null,
    pageCount: download ? download.output.documents.reduce((sum, doc) => sum + (doc.expected || 0), 0) : null,
    barcode: newestBarcode(barcodes),
  };
}

/** The type and custom fields of a new ticket for an API case: { type, fields }. steps: the case's ApiCaseStep rows. */
function newTicketFor(caseRecord, steps) {
  const own = steps.filter((step) => step.status === 'DONE');
  const view = { claimNo: caseRecord.claimNo, tpaCaseNumber: caseRecord.tpaCaseNumber, ...apiCaseView(own) };
  const facts = apiFacts(own);
  const known = Object.entries(API_FIELDS).map(([name, value]) => [name, value(view, facts)]).filter(([, value]) => value != null && value !== '');
  return { type: TICKET_TYPE, fields: { ...NEW_TICKET, ...Object.fromEntries(known) } };
}

function notConfiguredReason() {
  if (config.channel.driver !== 'freshdesk') return 'Freshdesk not in use (CHANNEL_DRIVER is not freshdesk)';
  if (!freshdesk.isConfigured()) return 'Freshdesk not configured (FRESHDESK_DOMAIN or FRESHDESK_API_KEY is empty)';
  return null;
}

// Whether this step already sent the ticket status for the case's current status: its own record comes after the last
// time the case reached that status. A same-status event from another step (a member review recheck logs one every
// run) is not a new arrival. events: oldest first.
function statusSent(events, currentStatus) {
  const last = events
    .filter((event) => event.newStatus === currentStatus && (event.blockName === BLOCK_NAME || event.prevStatus !== event.newStatus))
    .pop();
  return last?.blockName === BLOCK_NAME;
}

// What each source's ticket query needs. Email: the ticket the customer's claim email opened (inbound, one).
// API: a ticket ULINK opened to ask the member (outbound: the held draft or the first email). With more than one (the
// default address first, the member's own later), the newest is the member's conversation.
const SOURCES = {
  EMAIL: { direction: 'inbound', statuses: TICKET_STATUS, completed: 'MEMBER_VERIFIED' },
  API: { direction: 'outbound', statuses: API_TICKET_STATUS, completed: 'API_DOCUMENTS_VERIFIED' },
};

// The source's cases changed in the window that have a Freshdesk ticket, with its id and the facts the fields need
// beyond the case row.
async function casesWithTickets(source) {
  const { direction, statuses, completed } = SOURCES[source];
  const cases = await Case.findAll({
    where: { source, updatedAt: { [Op.gte]: new Date(Date.now() - LOOKBACK_MS) } },
    include: [
      {
        model: EmailThread,
        required: true,
        attributes: ['id'],
        include: [{
          model: EmailMessage,
          required: true,
          attributes: ['messageId', 'receivedAt', 'createdAt'],
          where: { direction, messageId: { [Op.like]: 'fd-ticket:%' } },
        }],
      },
      {
        model: CaseEvent,
        required: false,
        attributes: ['blockName', 'prevStatus', 'newStatus', 'createdAt'],
        // Real status changes and this step's own records only: a member review recheck writes a same-status event
        // every run, and loading those would grow without end (statusSent ignores them too).
        where: {
          newStatus: [completed, ...Object.keys(statuses)],
          [Op.or]: [{ blockName: BLOCK_NAME }, { prevStatus: null }, { prevStatus: { [Op.ne]: col('CaseEvents.new_status') } }],
        },
      },
    ],
  });
  const steps = source === 'API' && cases.length
    ? await ApiCaseStep.findAll({ where: { caseId: cases.map((c) => c.id) } })
    : [];
  return cases.map((caseRecord) => {
    const tickets = caseRecord.EmailThreads.flatMap((thread) => thread.EmailMessages).sort((a, b) => a.createdAt - b.createdAt);
    const ticketMessage = source === 'API' ? tickets[tickets.length - 1] : tickets[0];
    const events = [...caseRecord.CaseEvents].sort((a, b) => a.createdAt - b.createdAt);
    const done = events.find((event) => event.newStatus === completed && event.blockName !== BLOCK_NAME);
    const facts = {
      receivedAt: ticketMessage.receivedAt || ticketMessage.createdAt,
      completedAt: done?.createdAt || null,
      statusSent: statusSent(events, caseRecord.currentStatus),
    };
    if (source !== 'API') return { caseRecord, ticketId: ticketMessage.messageId.slice('fd-ticket:'.length), facts };
    const own = steps.filter((step) => step.caseId === caseRecord.id && step.status === 'DONE');
    return {
      caseRecord: { ...caseRecord.get({ plain: true }), ...apiCaseView(own) },
      ticketId: ticketMessage.messageId.slice('fd-ticket:'.length),
      facts: { ...facts, ...apiFacts(own) },
    };
  });
}

// Records that the ticket status for the case's current status went out, so later runs leave the ticket status alone.
async function recordStatusSent(caseRecord, ticketId, status) {
  await CaseEvent.create({
    caseId: caseRecord.id,
    blockName: BLOCK_NAME,
    prevStatus: caseRecord.currentStatus,
    newStatus: caseRecord.currentStatus,
    message: `Freshdesk ticket ${ticketId} status set to ${status}`,
  });
}

// source: the pipeline's cases (EMAIL or API).
async function run({ source = 'EMAIL' } = {}) {
  const notConfigured = notConfiguredReason();
  if (notConfigured) throw new Error(`freshdesk-ticket-update: ${notConfigured}`);
  const summary = { updated: 0, unchanged: 0, errors: [] };
  for (const { caseRecord, ticketId, facts } of await casesWithTickets(source)) {
    try {
      const update = ticketUpdateFor(caseRecord, facts);
      summary[await updateTicket(ticketId, update)] += 1;
      if (update.status) await recordStatusSent(caseRecord, ticketId, update.status);
    } catch (error) {
      // Left for the next run; the case itself does not change.
      summary.errors.push({ caseId: caseRecord.id, ticketId, error: error.message });
    }
  }
  return summary;
}

module.exports = { run, notConfiguredReason, ticketUpdateFor, newTicketFor, statusSent, newestBarcode };
