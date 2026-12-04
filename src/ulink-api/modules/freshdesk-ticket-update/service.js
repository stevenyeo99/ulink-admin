const { Op } = require('sequelize');
const { Case, EmailThread, EmailMessage } = require('../../db/models');
const config = require('../../config');
const freshdesk = require('../../channels/freshdeskClient');
const { updateTicket } = require('../../channels/freshdeskChannel');
const { claimDates } = require('../member-verification/sameDateClaims');

/**
 * freshdesk-ticket-update: shows an email case's progress on its Freshdesk ticket, as the ticket status and custom
 * fields (docs/imp/CR/SYSTEM_6/freshdesk/FRESHDESK_TICKET_UPDATE_PLAN.md). Email cases only; API cases are out of
 * scope. Runs after member-verification, document-checking and ias-claim-creation (modules/pipeline/service.js).
 * It compares with the live ticket, so a repeat run changes nothing and no database column is needed.
 */

// A case that changed in this window is looked at again on every run.
const LOOKBACK_MS = 24 * 60 * 60 * 1000;

// Pipeline stages, in order. A field is filled once its case reaches the field's stage.
const STAGES = ['MEMBER_VERIFY', 'DOCUMENT_CHECK', 'IAS_SUBMIT'];
const NOT_VERIFIED_YET = ['EMAIL_RECEIVED', 'ATTACHMENTS_STORED', 'READY_FOR_DOCUMENT_READING', 'RECOGNIZED', 'NOT_RECOGNIZED', 'MANUAL_REVIEW'];
const VERIFIED_NOT_CHECKED = ['MEMBER_REVIEW_REQUIRED', 'BENEFIT_REVIEW', 'READY_FOR_DOCUMENT_CHECKING'];
const SUBMITTED = ['CLAIM_CREATED', 'CSR_SENT'];

// The stage a case status has reached: -1 before member verification. Every email status not listed above is past
// the document check and before IAS submit (INCOMPLETE, the review holds, console upload, preparation, a failed submit).
function stageOf(currentStatus) {
  if (NOT_VERIFIED_YET.includes(currentStatus)) return -1;
  if (VERIFIED_NOT_CHECKED.includes(currentStatus)) return STAGES.indexOf('MEMBER_VERIFY');
  if (SUBMITTED.includes(currentStatus)) return STAGES.indexOf('IAS_SUBMIT');
  return STAGES.indexOf('DOCUMENT_CHECK');
}

// The ticket status for a case status. Null: leave the ticket as it is (Open from Freshdesk).
function ticketStatus(currentStatus) {
  const stage = STAGES[stageOf(currentStatus)];
  if (!stage) return null;
  if (stage === 'IAS_SUBMIT') return 'Claim Submit';
  if (currentStatus === 'INCOMPLETE') return 'Document Incomplete';
  return 'Member Verify';
}

// The amount sent to IAS: the claim lines added up. Freshdesk's number field takes whole numbers only.
function claimAmount(caseRecord) {
  const amounts = (caseRecord.iasClaimPayload?.Items || []).map((item) => Number(item?.PresentedAmt)).filter(Number.isFinite);
  return amounts.length ? Math.round(amounts.reduce((sum, amount) => sum + amount, 0)) : null;
}

// The ticket's custom fields. A new property is one row here (and the field in Freshdesk). Names match ULINK
// production (freshdesk_ticket_fields.md). The TPA numbers are the ones the IAS payload sends (payloadBuilder.js).
const FIELDS = [
  { name: 'cf_ayasompo_case_number', stage: 'DOCUMENT_CHECK', value: (c) => c.extractedFields?.claim?.insurer_case_number },
  { name: 'cf_ayasompo_claim_number', stage: 'DOCUMENT_CHECK', value: (c) => c.extractedFields?.policy?.issue_no },
  { name: 'cf_claimant_name', stage: 'DOCUMENT_CHECK', value: (c) => c.extractedFields?.claimant?.claimant_name },
  { name: 'cf_policy_number', stage: 'DOCUMENT_CHECK', value: (c) => c.extractedFields?.policy?.policy_no },
  { name: 'cf_incurred_date', stage: 'DOCUMENT_CHECK', value: (c) => claimDates(c.extractedFields || {}).visit },
  { name: 'cf_claim_no', stage: 'IAS_SUBMIT', value: (c) => c.claimNo },
  { name: 'cf_claim_amount', stage: 'IAS_SUBMIT', value: claimAmount },
];

// What the ticket must show for this case: { status, fields }.
function ticketUpdateFor(caseRecord) {
  const reached = stageOf(caseRecord.currentStatus);
  const fields = Object.fromEntries(FIELDS
    .filter((field) => reached >= STAGES.indexOf(field.stage))
    .map((field) => [field.name, field.value(caseRecord) ?? null]));
  return { status: ticketStatus(caseRecord.currentStatus), fields };
}

function notConfiguredReason() {
  if (config.channel.driver !== 'freshdesk') return 'Freshdesk not in use (CHANNEL_DRIVER is not freshdesk)';
  if (!freshdesk.isConfigured()) return 'Freshdesk not configured (FRESHDESK_DOMAIN or FRESHDESK_API_KEY is empty)';
  return null;
}

// Email cases changed in the window that came from a Freshdesk ticket, with that ticket's id.
async function casesWithTickets() {
  const cases = await Case.findAll({
    where: { source: 'EMAIL', updatedAt: { [Op.gte]: new Date(Date.now() - LOOKBACK_MS) } },
    include: [{
      model: EmailThread,
      required: true,
      attributes: ['id'],
      include: [{ model: EmailMessage, required: true, attributes: ['messageId'], where: { direction: 'inbound', messageId: { [Op.like]: 'fd-ticket:%' } } }],
    }],
  });
  return cases.map((caseRecord) => ({
    caseRecord,
    ticketId: caseRecord.EmailThreads[0].EmailMessages[0].messageId.slice('fd-ticket:'.length),
  }));
}

async function run() {
  const notConfigured = notConfiguredReason();
  if (notConfigured) throw new Error(`freshdesk-ticket-update: ${notConfigured}`);
  const summary = { updated: 0, unchanged: 0, errors: [] };
  for (const { caseRecord, ticketId } of await casesWithTickets()) {
    try {
      summary[await updateTicket(ticketId, ticketUpdateFor(caseRecord))] += 1;
    } catch (error) {
      // Left for the next run; the case itself does not change.
      summary.errors.push({ caseId: caseRecord.id, ticketId, error: error.message });
    }
  }
  return summary;
}

module.exports = { run, notConfiguredReason, ticketUpdateFor };
