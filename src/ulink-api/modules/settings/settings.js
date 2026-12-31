const { Setting } = require('../../db/models');

// Switches changed on the console's STP settings and System settings pages (super admin). Each default keeps the behaviour the system had
// before the switch existed, unless the owner decided otherwise (noted per setting).
const DEFAULTS = {
  // The human-in-the-loop switches (2026-09-29). Both off until Ulink decides.
  // A claim with an open review point (the AI unsure, a possible exclusion, …) never goes STP — a
  // person checks it first (the JD3 path). Doubt about a diagnosis code the AI found does not count (owner 2026-12-31).
  stpBlockOnReviewPoints: false,
  // The document check passed, but the AI was unsure (at or below the threshold) about an item: the case stops for a
  // person to confirm before claim preparation / the IAS revision (SYSTEM_4 E4-09). Off until turned on.
  holdUnsureDocumentPass: false,
  // API cases: the AI was unsure of the ICD-10 diagnosis code (it fell back to the default, or at or below the
  // threshold): the case stops for a person to choose the code before the IAS revision. On (owner, 2026-10-20).
  holdUnsureDiagnosis: true,
  // The AI had no benefit, no head, or was unsure of a voucher's benefit: the case stops for a person to choose it — at the
  // member check, before the documents (BENEFIT_REVIEW / API_BENEFIT_REVIEW, both flows, SYSTEM_5 member balance phase C),
  // and at claim preparation for a voucher that changed since (API_PREPARATION_REVIEW). On (owner, 2026-10-20).
  holdUnsureBenefit: true,
  // API cases: the AI couldn't tell, or was unsure of, a voucher's vitamins / supplements (no amount, an amount above the
  // voucher, or at or below the threshold): the case stops for a person to set the manual rejection (amount and remark)
  // on each voucher (same stop). On (owner, 2026-10-20).
  holdUnsureVitamin: true,
  // A voucher with vitamins / supplements: the claim is approved by a person (JD3), never STP (SYSTEM_4 E4-10).
  // On from the start — ULINK asked for it at the 02-Oct demo.
  vitaminsBlockStp: true,
  // Which cases the system works on (SYSTEM_4 E4-01, 2026-10-14 — API cases go live first). A source switched off:
  // its pipeline doesn't run and its tab is hidden on the work pages. Its cases are kept, untouched.
  emailCasesEnabled: true,
  apiCasesEnabled: true,
  // Read the mailbox (IMAP) — off: the inbox step (email-intake) is skipped in both pipelines, and the API pipeline's
  // reply step (api-reply-intake) too, without editing .env or a restart (SYSTEM_4 E4-02). Sending email is not affected.
  mailboxEnabled: true,
  // At or below this confidence (0–1) the AI counts as unsure: a review point on the case (SYSTEM_4 E4-07).
  // Every missing-documents request waits for a person whatever the confidence (owner, 2026-12-14). 0.7 decided by ULINK (14-Oct feedback); was a fixed 0.5 before.
  aiConfidenceThreshold: 0.7,
  // A case waiting for a person longer than this many working days is flagged overdue in the review queue and approvals
  // (SYSTEM_4 E4-19 / E6). 2 is a placeholder until ULINK sets its ageing limit (Q20).
  overdueWorkingDays: 2,
  // The Overview turns red when a pipeline has had no run for this many minutes (SYSTEM_4 E6) — 3× the UAT cron interval
  // (docs/deployment/CRONTAB_SETUP.md: email every 10 min, API every 30). Raise them for a business-hours schedule.
  pipelineStaleMinutesEmail: 30,
  pipelineStaleMinutesApi: 90,
  // A voucher dated more than this many days before or after the visit is most likely misread (E3 check 2026-10-15:
  // a July visit with a voucher read as January) — "Values read look valid" marks it unsure (SYSTEM_4 E4-08).
  voucherDaysBeforeVisit: 30,
  // Before the AI maps a claim's pages, it gets trusted reviewer notes from past claims of the same hospital — lessons
  // only, never past values (SYSTEM_4 F3, E4-15 step 4). Off: the AI reads every claim without them. On from the start —
  // the owner approved it so (2026-10-16); it does nothing until a correction is marked trusted.
  usePastCorrections: true,
  // The dates on each photo page are read a second time from the full-size photo (claim-recognition/pageDates.js): one more
  // AI call per photo page. Off until the owner turns it on (2026-12-29).
  readDatesFromPhotos: false,
  // API cases: which IAS policies (policyRefNo on the claim list row) become cases. all: every policy. include: only
  // the claims of apiPolicyRefNos. exclude: every claim but those of apiPolicyRefNos. An empty list filters nothing.
  // 'include' by default: a list saved before the mode existed keeps meaning "only these".
  // A row with no policyRefNo (IAS has not added the field yet) is kept, so a missing field never drops a claim.
  apiPolicyMode: 'include',
  apiPolicyRefNos: [],
  // Email cases (Freshdesk): the same choice for new claim tickets, on a list of its own (owner, 2026-12-15: API can
  // start on policy A and email on policy B). The policy is the second [ ] value of the AYAS claim subject. While a
  // list is saved, a ticket whose subject has no such value is skipped in both modes (owner).
  emailPolicyMode: 'include',
  emailPolicyRefNos: [],  // API cases: every member email (the documents request, which on Freshdesk opens the ticket, and the settlement
  // report) goes to the member's own address: the claim form, else IAS member info, else API_CASE_CUSTOMER_EMAIL. Off: always API_CASE_CUSTOMER_EMAIL.
  // Off by default (owner, 2026-12-16, API_TICKET_PLAN.md Phase 1).
  apiMemberOwnEmail: false,
  // Email and API cases: email the customer for missing documents (owner, 2026-12-28). Off: only the email is skipped,
  // whichever button asked for it (release, Ask the customer, Save and request); the case moves on as usual, and an API
  // case opens no Freshdesk ticket. Skipped requests are not sent later. Checked where each flow sends:
  // document-checking queueMissingDocumentsEmail and api-email-sender.
  emailCustomerForDocuments: true,
  // API cases: email the team notices (with the AI summary) to INTERNAL_REVIEW_EMAIL. Off by default (owner, 2026-12-28:
  // the team reads the summary on the console and in IAS): a notice only goes on the case's Freshdesk ticket, as a
  // private note, once it has one. Email cases always send theirs.
  emailTeamForApiCases: false,
};

// Settings that take one of a fixed set of values.
const POLICY_MODES = ['all', 'include', 'exclude'];
const CHOICES = { apiPolicyMode: POLICY_MODES, emailPolicyMode: POLICY_MODES };
// Each policy list and the mode that gives it its meaning: saved together (stpSettingsController).
const POLICY_SETTINGS = { apiPolicyRefNos: 'apiPolicyMode', emailPolicyRefNos: 'emailPolicyMode' };

// Settings that are whole numbers in a range (the rest of the numbers are shares 0–1). Sent to the console with the
// settings, so its form checks the same ranges.
const WHOLE_NUMBERS = { overdueWorkingDays: [1, 30], pipelineStaleMinutesEmail: [5, 4320], pipelineStaleMinutesApi: [5, 4320], voucherDaysBeforeVisit: [1, 365] };

// The source switch for a pipeline / case source ('EMAIL' / 'API').
const SOURCE_SETTING = { EMAIL: 'emailCasesEnabled', API: 'apiCasesEnabled' };

// The settings as last read, for code that can't wait on the database — the assessment summary is built in plain
// functions all over the API. Refreshed by every getSettings(): at startup (bin/www), at each pipeline run (the source
// check), on every console page (the source tabs) and after a save.
// ponytail: in-process copy, right for the one API process we run; with several processes, read per request instead.
let lastRead = { ...DEFAULTS };

// transaction: pass it when called inside one. The server has one database connection (SUPABASE_DB_POOL_MAX=1), so a read
// outside the open transaction waits for a second one until it times out, and the transaction rolls back.
async function getSettings(transaction = null) {
  const rows = await Setting.findAll({ where: { key: Object.keys(DEFAULTS) }, transaction });
  lastRead = { ...DEFAULTS, ...Object.fromEntries(rows.map((r) => [r.key, r.value])) };
  return lastRead;
}

const lastReadSettings = () => lastRead;

// Written on the case when the setting above skips an email.
const DOCUMENT_EMAIL_SKIPPED = 'Customer not emailed for the missing documents: the email is switched off (System settings). The team asks the customer.';

// How a list setting's values are compared: case and spaces around a value don't matter.
const normalizeListValue = (value) => String(value).trim().toUpperCase();

// Whether a claim of `policy` passes a policy list setting: mode all, include or exclude, list stored normalized. Mode
// all or an empty list lets every claim in. A claim with no policy: `missing` says (API keeps it, email skips it).
function policyAllowed(mode, list, policy, { missing }) {
  if (mode === 'all' || list.length === 0) return true;
  const value = policy == null ? '' : normalizeListValue(policy);
  if (value === '') return missing;
  return list.includes(value) === (mode === 'include');
}

// Why a value can't be saved, or null. Each setting takes the type of its default; the threshold is a share 0–1,
// the working-day limit a whole number in its range.
function settingError(key, value) {
  if (!(key in DEFAULTS)) return `Unknown switch ${key}.`;
  if (Array.isArray(DEFAULTS[key])) {
    if (!Array.isArray(value) || value.some((v) => typeof v !== 'string' || v.trim() === '')) return `${key} must be a list of non-empty values.`;
    const normalized = value.map(normalizeListValue);
    return new Set(normalized).size === normalized.length ? null : `${key} has a value twice.`;
  }
  if (typeof DEFAULTS[key] === 'boolean') return typeof value === 'boolean' ? null : `${key} must be on or off.`;
  if (CHOICES[key]) return CHOICES[key].includes(value) ? null : `${key} must be one of ${CHOICES[key].join(', ')}.`;
  if (WHOLE_NUMBERS[key]) {
    const [min, max] = WHOLE_NUMBERS[key];
    return Number.isInteger(value) && value >= min && value <= max ? null : `${key} must be a whole number from ${min} to ${max}.`;
  }
  return typeof value === 'number' && value >= 0 && value <= 1 ? null : `${key} must be a percentage from 0 to 100.`;
}

// Only known keys, each of its own type; a list is stored normalized. transaction: to save with other changes (the STP / System settings form).
async function setSettings(changes, updatedBy, { transaction } = {}) {
  for (const [key, value] of Object.entries(changes)) {
    const error = settingError(key, value);
    if (error) throw new Error(error);
    const stored = Array.isArray(value) ? value.map(normalizeListValue) : value;
    await Setting.upsert({ key, value: stored, updatedBy }, { transaction });
  }
}

module.exports = { DOCUMENT_EMAIL_SKIPPED, getSettings, lastReadSettings, setSettings, settingError, normalizeListValue, policyAllowed, POLICY_SETTINGS, DEFAULTS, SOURCE_SETTING, WHOLE_NUMBERS };
