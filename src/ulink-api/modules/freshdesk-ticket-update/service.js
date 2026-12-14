const { Op, col } = require('sequelize');
const { Case, CaseEvent, EmailThread, EmailMessage } = require('../../db/models');
const config = require('../../config');
const freshdesk = require('../../channels/freshdeskClient');
const { updateTicket } = require('../../channels/freshdeskChannel');
const { todayInIasTimezone } = require('../shared/iasDates');

/**
 * freshdesk-ticket-update: shows an email case's progress on its Freshdesk ticket, as the ticket status, type and
 * custom fields (Rules in docs/imp/CR/SYSTEM_6/freshdesk/FRESHDESK_TICKET_UPDATE_PLAN.md). Email cases only; API cases
 * are out of scope. Runs once at the end of each pipeline run (modules/pipeline/service.js).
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
};

// Before recognition, or not a claim: the ticket gets no type and no fields.
const NOT_A_CLAIM_YET = ['EMAIL_RECEIVED', 'ATTACHMENTS_STORED', 'READY_FOR_DOCUMENT_READING', 'NOT_RECOGNIZED', 'MANUAL_REVIEW'];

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
  // STP only, once IAS created the claim (claimNo; a rejected submit also saves its answer in iasClaimResult). IAS
  // validates an STP claim at submit (isValidation Y) and answers with the approved total. A non-STP
  // claim is approved later by a person in IAS, so it waits for Get Claim Status (Phase 6).
  cf_approved_claim_amount: (c) => (c.isStp === true && c.claimNo ? rounded(c.iasClaimResult?.payload?.totalApprovedAmt) : null),
  cf_claim_submitted_date: (c, facts) => dateOf(facts.receivedAt),
  cf_complete_claim_date: (c, facts) => dateOf(facts.completedAt),
  cf_dental_or_vision: (c) => {
    const item = (c.documentCheckResult?.checklist || []).find((i) => i?.code === 'BENEFIT_TYPE');
    return item ? DENTAL_OR_VISION[item.benefitType?.code] || 'None' : null;
  },
  cf_no_of_documents: (c) => c.consoleUploadResult?.pageCount,
  cf_claims_uploaded_date: (c) => dateOf(c.consoleUploadResult?.completedAt),
  cf_case_uploaded_by: (c) => (c.consoleUploadResult ? STPAI : null),
  cf_claim_number: (c) => c.claimNo,
  cf_case_done_by: (c) => (c.claimNo ? STPAI : null),
  // STP claims only: a JD3 person approves the others in IAS and fills it.
  cf_case_approved_by: (c) => (c.currentStatus === 'CSR_SENT' ? STPAI : null),
};

/**
 * What the ticket must show for this case: { status, type, fields }.
 * facts: what the case row does not hold, read with it: receivedAt (the ticket's first email), completedAt (the
 * first MEMBER_VERIFIED event, all document checks passed) and statusSent (this step already sent the ticket status
 * for the case's current status).
 */
function ticketUpdateFor(caseRecord, facts = {}) {
  if (NOT_A_CLAIM_YET.includes(caseRecord.currentStatus)) return { status: null, type: null, fields: {} };
  return {
    status: facts.statusSent ? null : TICKET_STATUS[caseRecord.currentStatus] || null,
    type: 'Claim Submission',
    fields: Object.fromEntries(Object.entries(FIELDS).map(([name, value]) => [name, value(caseRecord, facts) ?? null])),
  };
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

// Email cases changed in the window that came from a Freshdesk ticket, with that ticket's id and the facts the
// fields need beyond the case row.
async function casesWithTickets() {
  const cases = await Case.findAll({
    where: { source: 'EMAIL', updatedAt: { [Op.gte]: new Date(Date.now() - LOOKBACK_MS) } },
    include: [
      {
        model: EmailThread,
        required: true,
        attributes: ['id'],
        include: [{
          model: EmailMessage,
          required: true,
          attributes: ['messageId', 'receivedAt', 'createdAt'],
          where: { direction: 'inbound', messageId: { [Op.like]: 'fd-ticket:%' } },
        }],
      },
      {
        model: CaseEvent,
        required: false,
        attributes: ['blockName', 'prevStatus', 'newStatus', 'createdAt'],
        // Real status changes and this step's own records only: a member review recheck writes a same-status event
        // every run, and loading those would grow without end (statusSent ignores them too).
        where: {
          newStatus: ['MEMBER_VERIFIED', ...Object.keys(TICKET_STATUS)],
          [Op.or]: [{ blockName: BLOCK_NAME }, { prevStatus: null }, { prevStatus: { [Op.ne]: col('CaseEvents.new_status') } }],
        },
      },
    ],
  });
  return cases.map((caseRecord) => {
    const ticketMessage = caseRecord.EmailThreads[0].EmailMessages[0];
    const events = [...caseRecord.CaseEvents].sort((a, b) => a.createdAt - b.createdAt);
    const verified = events.find((event) => event.newStatus === 'MEMBER_VERIFIED' && event.blockName !== BLOCK_NAME);
    return {
      caseRecord,
      ticketId: ticketMessage.messageId.slice('fd-ticket:'.length),
      facts: {
        receivedAt: ticketMessage.receivedAt || ticketMessage.createdAt,
        completedAt: verified?.createdAt || null,
        statusSent: statusSent(events, caseRecord.currentStatus),
      },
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

async function run() {
  const notConfigured = notConfiguredReason();
  if (notConfigured) throw new Error(`freshdesk-ticket-update: ${notConfigured}`);
  const summary = { updated: 0, unchanged: 0, errors: [] };
  for (const { caseRecord, ticketId, facts } of await casesWithTickets()) {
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

module.exports = { run, notConfiguredReason, ticketUpdateFor, statusSent };
