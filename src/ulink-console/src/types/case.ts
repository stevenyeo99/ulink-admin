// Mirrors ulink-api/src/controllers/cases/casesController.js's response shapes and
// db/models/case.js / caseEvent.js / emailThread.js / emailMessage.js / emailAttachment.js.

import type { Source } from './pipeline';

// The names on every case list (ulink-api modules/shared/policyNames.js): company is AYAS for an individual policy.
export interface PolicyNames {
  company: string | null;
  claimant: string | null;
}

export interface CaseSummary extends PolicyNames {
  id: string;
  currentStatus: string;
  source: Source;
  claimNo: string | null;
  tpaCaseNumber: string | null;
  recognizedType: string | null;
  createdAt: string;
  updatedAt: string;
  summary: string | null;
}

// GET /api/cases query — every field optional; the console's filters and dashboard links.
export interface CaseListQuery {
  source?: Source;
  status?: string;
  group?: string;
  module?: string;
  q?: string;
  company?: string;
  sort?: 'updatedAt' | 'createdAt' | 'claimNo' | 'status';
  dir?: 'asc' | 'desc';
  limit?: number;
  offset?: number;
}

// GET /api/cases/overview
export interface CaseOverview {
  total: number;
  newToday: number;
  groups: Record<string, number>;
  // The last 14 days' claims (Myanmar day received), by where they are now — the Overview chart.
  days: OutcomeDay[];
}

export interface OutcomeDay {
  day: string; // YYYY-MM-DD
  stp: number;
  approval: number;
  incomplete: number;
  processing: number;
  closed: number;
}

export interface ListCasesResponse {
  cases: CaseSummary[];
  total: number;
  limit: number;
  offset: number;
}

export interface ChecklistItem {
  /** PERSON_REQUEST only: the reviewer's own open lines. */
  requests?: { text: string }[];
  code?: string;
  label: string;
  passed: boolean | null;
  confidence?: number | null;
  note?: string | null;
  reason?: string | null; // why it passed or failed (SYSTEM_4 E4-08); checks before 2026-10-15 have none
  fields?: FieldRead[]; // FIELDS_READ only: every value the AI read with its evidence (SYSTEM_4 E3b)
  usedFields?: string[]; // a rule check made unsure by the values it read: those values (SYSTEM_4 E3b)
  editItems?: string[]; // the values a rule check compared, as correction items — offered for ✎ Edit on its line
  documents?: DocumentFound[]; // DOCUMENT_LIST only: the kind and date of each page (system checklist step 1)
  benefitType?: { code: string; desc: string; treatment: string | null }; // BENEFIT_TYPE only: the IAS benefit type the documents show (step 2)
  pages?: CheckPage[]; // the pages the check looked at, added when the case is read (UAT 17/11)
}

// One page a check looked at: what is on it ("Voucher 2", "Claimed amount") and the AI's page label ("claim.pdf - page 7").
export interface CheckPage {
  what: string;
  page: string;
}

// One page as the AI classified it (document_list), with its own confidence and reason. Information only.
export interface DocumentFound {
  page: string | null;
  kind: string;
  label: string;
  date: string | null;
  dateRead?: string; // the AI's date when it is not a real YYYY-MM-DD date
  confidence: number | null;
  reason: string | null;
}

// One value the AI read and how sure it was (SYSTEM_4 E3b); field is a path like "claimant.claimant_nrc_passport" or "voucher 1".
export interface FieldRead {
  field: string;
  label: string;
  value: string | number | null;
  confidence: number | null;
  reason: string | null;
  page: string | null;
  reportedBy?: string; // the check that already reports this unsure value (so the summary lists it once)
}

export interface DocumentCheckDetail {
  issue: string;
  code: string | null;
  reason: string | null;
}

export interface DocumentCheckResult {
  issues: string[];
  passed: boolean;
  details?: DocumentCheckDetail[];
  checklist?: ChecklistItem[];
}

export interface MemberVerifyHardChecks {
  coverageActive: boolean | null;
  nameMatch?: boolean | null;
  dobMatch: boolean | null;
  bankNameMatch: boolean | null;
  bankAccountNameMatch: boolean | null;
  bankAccountNumberMatch: boolean | null;
  policyNoMatch: boolean | null;
}

// The member balance (SYSTEM_5 member balance, ulink-api member-verification/memberBalance.js).
export interface BalancePick {
  /** 0-based voucher index. */
  voucher: number;
  benefitType: string | null;
  benefitHead: string | null;
  confidence: number | null;
  reason?: string | null;
  /** A person's choice (Choose the benefit). */
  chosen?: boolean;
}
export interface BalanceLine {
  /** 1-based voucher number; null = the claim total (no voucher yet). */
  voucher: number | null;
  enough: boolean | null;
  text: string;
}
export interface MemberBalance {
  checked: boolean;
  note: string | null;
  picks: BalancePick[];
  lines: BalanceLine[];
  /** Vouchers the AI was unsure of (0-based). */
  unsure?: number[];
  /** The heads the member's plan allows. */
  candidates?: BenefitCandidate[];
}

export interface MemberVerifyResult {
  balance?: MemberBalance;
  reasonCode?: string | null;
  reason?: string | null;
  /** Every failed check, first = reasonCode (cases checked from 2026-09-29). */
  issues?: { reasonCode: string; reason: string }[];
  // Empty ({}) when IAS found no member (MEMBER_NOT_FOUND) — no comparison was made.
  checks?: { hard?: MemberVerifyHardChecks; soft?: Record<string, { extracted: unknown; ias: unknown }> };
  [key: string]: unknown;
}

export interface ClaimPickMeta {
  pick: Record<string, unknown> | null;
  confidence: number | null;
  candidates: unknown[];
  // Present on diagnosis only (diagnosisPicker.js) — true when `pick` is a fallback
  // (e.g. the R69 "unspecified" ICD-10 code) rather than a real confident AI pick.
  // benefitPicker.js's per-line picks have no fallback and never set this.
  defaulted?: boolean;
}

// An ICD-10 code the diagnosis search found (ulink-api modules/icd10/lookup.js).
export interface DiagnosisCandidate {
  diagCode: string;
  diagDesc: string;
  similarity?: number;
}

// A benefit type + head on the member's own plan (ulink-api modules/shared/iasBenefits.js).
export interface BenefitCandidate {
  type: string;
  typeDesc: string | null;
  head: string | null;
  headDesc: string | null;
}

// A voucher's manual rejection for vitamins / supplements (IAS man_rej set 1). Amount null: none read.
export interface ManualRejection {
  vitamin_exclude_amount: number | null;
  vitamin_remark: string | null;
}

export interface ClaimPrepMeta {
  // reason: the AI's own words; chosen: a person chose it (API_PREPARATION_REVIEW); aiPick: then the AI's own pick (null:
  // none), absent on a claim prepared before it was kept.
  diagnosis: ClaimPickMeta & { text: string | null; reason?: string | null; chosen?: { by: string; comment: string }; aiPick?: ClaimPickMeta['pick']; doctorNote?: string | null; fromMedicalRecord?: { searchedAs: string; formCode?: string; otherFormPick?: DiagnosisCandidate } };
  lines: (ClaimPickMeta & {
    voucherType: string | null;
    subtotal: number | null;
    reason?: string | null;
    chosen?: { by: string; comment: string };
    aiPick?: ClaimPickMeta['pick'];
    // Vitamins / supplements on this voucher: the AI's reading (found, confidence) and rejection, and the one sent to IAS.
    vitamin?: { found: boolean | null; confidence: number | null; ai: ManualRejection | null; rejection: ManualRejection | null; chosen?: { by: string; comment: string } };
  })[];
  // What the claim preparation stop asked a person to decide: the diagnosis, the vouchers' benefit and the vouchers'
  // manual rejection (0-based).
  // amount: the voucher amounts do not match the claimed amount (owner 2026-11-12): decided by a correction.
  review?: { diagnosis: boolean; vouchers: number[]; rejections?: number[]; amount?: boolean };
}

export interface EmailAttachment {
  id: string;
  messageId: string;
  storageRef: string;
  originalFilename: string | null;
  contentType: string | null;
  sizeBytes: number | null;
  sourceUrl: string | null;
  createdAt?: string;
}

export interface EmailMessage {
  id: string;
  threadId: string;
  direction: 'inbound' | 'outbound';
  fromAddr: string | null;
  toAddr: string | null;
  ccAddr: string | null;
  subject: string | null;
  bodyText: string | null;
  receivedAt: string | null;
  status: string;
  /** The AI's reading of a customer's reply (ulink-api modules/reply-reading): a suggestion, a person decides. */
  replyReading: ReplyReading | null;
  EmailAttachments: EmailAttachment[];
}

export interface ReplyReading {
  /** code: the check behind an answered system item (older readings have none). */
  items: { item: string; from: 'system' | 'reviewer'; code?: string; result: 'answered' | 'still_needed' | 'not_answered' | 'unclear'; answer: string | null; quote: string | null; confidence: number | null; reason: string }[];
  sendsLater: boolean;
  question: string | null;
}

export interface EmailThread {
  id: string;
  caseId: string;
  subjectHint: string | null;
  EmailMessages: EmailMessage[];
}

export interface CaseDetail extends PolicyNames {
  id: string;
  currentStatus: string;
  /** Set while the review lane checks the case again after a person's decision (SYSTEM_5): read-only meanwhile. */
  reviewPendingAt?: string | null;
  reviewPendingBy?: string | null;
  recognizedType: string | null;
  extractedFields: unknown;
  documentCheckResult: DocumentCheckResult | null;
  /** API cases at API_DOCUMENTS_REVIEW: why the document check waits for a person (the AI unsure, a person corrected items). */
  documentsHeldFor?: string[];
  /** API cases at API_REQUEST_REVIEW: the request to the customer that waits for a person, and why (owner, 2026-12-14). */
  heldRequest?: { issues: string[]; heldFor: string[] };
  memberVerifyResult: MemberVerifyResult | null;
  iasMemberInfoResponse: unknown;
  iasClaimPayload: unknown;
  claimPrepMeta: ClaimPrepMeta | null;
  /** API cases at the document stop: claim preparation run as a preview (nothing sent to IAS), so the reviewer decides
   *  the claim findings in the same visit (UAT 17/11). error: the preview did not run (the AI or IAS did not answer). */
  preparationPreview?: { claimPrepMeta?: ClaimPrepMeta; review?: ClaimPrepMeta['review'] | null; isStp?: boolean | null; error?: string } | null;
  // The claim choices a person saved after that preview (ulink-api caseView.js): shown over it on the review page.
  preparationChoice?: {
    by: string;
    comment: string;
    diagnosis?: { diagCode: string; diagDesc?: string | null } | null;
    benefits?: { voucher: number; key: SavedVoucherKey; benefitType: string; benefitHead: string | null }[];
    rejections?: { voucher: number; key: SavedVoucherKey; amount: number | null; remark: string | null }[];
  };
  iasClaimResult: unknown;
  claimNo: string | null;
  source: Source;
  tpaCaseNumber: string | null;
  createdAt: string;
  updatedAt: string;
  EmailThreads: EmailThread[];
}

export interface CaseEvent {
  id: string;
  caseId: string;
  blockName: string;
  prevStatus: string | null;
  newStatus: string;
  reasonCode: string | null;
  message: string | null;
  createdAt: string;
}

// A case-level document (ulink_case_documents) — an API case's console image, or a case-page upload (no barcode).
export interface CaseDocument {
  id: string;
  caseId: string;
  origin: 'CONSOLE' | 'UPLOAD';
  barcodeId: string | null;
  scanId: string | null;
  originalFilename: string;
  contentType: string | null;
  sizeBytes: number | null;
  createdAt: string;
}

// One API job run for the case (ulink_api_case_steps): what it received and produced.
export interface ApiCaseStep {
  id: string;
  job: string;
  status: 'DONE' | 'WAITING' | 'FAILED';
  input: unknown;
  output: unknown;
  error: string | null;
  startedAt: string;
  finishedAt: string | null;
}

// Explanation trail built by the API (modules/assessment-summary/summary.js): what was decided on this
// case, why, how sure, how it was verified, and where a person should look.
export interface AssessmentReview {
  reason: string;
  mightBeWrong: string[];
  check: string;
}

/** A reviewer already overrode the check this came from (ulink-api modules/case-override). */
export interface AssessmentOverride {
  at: string | null;
  /** "Overridden by <name> (<username>) — <why the check was wrong>: <reason>" */
  note: string;
}

export interface AssessmentLine {
  decision: string;
  /** Which check the line came from: member, documents, corrections, claim. */
  area?: string;
  overridden?: AssessmentOverride;
  result: string;
  status: 'ok' | 'issue' | 'not_checked';
  why: string;
  confidence: string | null;
  /** How it was verified: 'Rule', 'Cross-checked', 'AI self-rated' — plus ', AI translated' when Burmese text was translated first. */
  verified: string;
  review: AssessmentReview | null;
}

/** One stage of "why the case went this way" (ulink-api modules/assessment-summary/journey.js). */
export interface JourneyStep {
  stage: string;
  result: string;
  why: string | null;
}

export interface AssessmentSummary {
  /** The case's path so far, one step per stage, with the reason; the last step is where it is now. */
  journey?: JourneyStep[];
  lines: AssessmentLine[];
  reviewPoints: (AssessmentReview & { decision: string; overridden?: AssessmentOverride })[];
  needsReview: boolean;
}

// Whether a reviewer can override this case's check (ulink-api modules/case-override/override.js).
// allowed false + reason null: not an overridable status (nothing to show).
export interface CaseOverrideInfo {
  allowed: boolean;
  target?: string;
  reason?: string | null;
  /** Finding id → label: "why the check was wrong". */
  findings: Record<string, string>;
}

/** One call to the AI (ulink-api ulink_llm_calls, SYSTEM_4 E4-26). */
export interface LlmCall {
  id: string;
  caseId: string | null;
  job: string | null;
  callType: 'vision' | 'text';
  promptName: string | null;
  promptVersion: string | null;
  model: string | null;
  status: 'ok' | 'error' | 'timeout' | 'too_long';
  durationMs: number | null;
  promptTokens: number | null;
  completionTokens: number | null;
  estimatedTokens: number | null;
  output: string | null;
  confidence: number | null;
  error: string | null;
  createdAt: string;
}

/** "Next" at the top of the case page (ulink-api modules/assessment-summary/nextAction.js, SYSTEM_4 E4-21). */
export interface NextAction {
  text: string;
  who: 'Claims team' | 'JD3' | 'Customer' | null;
  /** A person has to do something now. */
  act: boolean;
}

export interface GetCaseResponse {
  case: CaseDetail;
  events: CaseEvent[];
  documents: CaseDocument[];
  override: CaseOverrideInfo;
  assessmentSummary: AssessmentSummary;
  nextAction: NextAction;
  /** API cases only. Their CaseDetail fields (extractedFields, …) are filled from these by the API. */
  apiSteps?: ApiCaseStep[];
  corrections: CorrectionsInfo;
  requests: RequestsInfo;
  claim: CaseClaim | null;
  /** A case IAS or the console refused: what a person can try again (ulink-api modules/case-retry/retry.js). */
  retry: RetryInfo | null;
  /** Whether a person can close the case now, or it is closed (ulink-api modules/case-close/close.js). */
  close: CaseCloseInfo;
}

export interface CaseCloseInfo {
  closed: boolean;
  allowed: boolean;
  reason: string | null;
  /** What closing stops, for a claim that waits in IAS. */
  warning?: string;
}

export interface RetryInfo {
  actions: { id: 'send' | 'prepare' | 'upload'; label: string; target: string }[];
  note: string;
}

// A reviewer's own checklist lines on this case (SYSTEM_4 E4-28, ulink-api modules/case-requests/requests.js).
export interface RequestsInfo {
  /** The case is at a status where a request can be made now. */
  allowed: boolean;
  /** Saving keeps the case at its status (the claim preparation stop); otherwise it moves to wait for documents. */
  stays: boolean;
  /** The review page adds lines with its findings; false while the case waits for the customer (case page only). */
  withFindings: boolean;
  /** Lines still open — the AI can't check them; a person confirms them. */
  open: { id: string; text: string; by: string; at: string }[];
}

// The customer missing-documents email as it would read now (SYSTEM_4 E4-29) — to copy, never sent by the system.
export interface EmailDraft {
  /** Open system checklist items (the AI and the rules). */
  system: string[];
  /** Reviewer checklist lines. */
  reviewer: string[];
  /** The email body, or null when there is nothing to ask for. */
  text: string | null;
}

// One entry of a case's single timeline (SYSTEM_4 E4-24, ulink-api modules/case-timeline/timeline.js).
export type TimelineKind = 'people' | 'ai' | 'email' | 'ias' | 'system';
export interface TimelineEntry {
  at: string;
  kind: TimelineKind;
  source: string;
  what: string;
  why: string | null;
}

// Who is reviewing a case right now (SYSTEM_4 E4-22, ulink-api modules/case-claim/claim.js); null = nobody.
export interface CaseClaim {
  username: string;
  name: string;
  claimedAt: string;
  expiresAt: string;
}

// Per-item correction (SYSTEM_4 E4-12, ulink-api modules/ai-feedback/corrections.js).
// ias_outdated / exception: the AI was right, a person lets a check pass anyway (check verdicts only).
export type WrongStep = 'reading' | 'mapping' | 'check' | 'ias_outdated' | 'exception';

export interface CorrectionOption {
  kind: 'value' | 'verdict';
  item: string;
  label: string;
  /** remove / restore: remove a voucher that is not part of the claim, or put it back (UAT 17/11). */
  type: 'text' | 'date' | 'amount' | 'verdict' | 'choice' | 'remove' | 'restore';
  current: string | number | boolean | null;
  /** type 'choice': the values a person picks from (voucher type, type of patient). */
  choices?: string[];
  canFail?: boolean;
  /** A member finding ("member:…"): what the member check found — the reviewer marks it OK one by one. */
  note?: string;
  /** remove / restore: the voucher's number (1-based). member:balance: the short vouchers it covers ("2|OP|LAB|5000"). */
  voucher?: number;
  coverKeys?: string[];
}

export interface Correction {
  id: string;
  /** confirm: "✓ Right" in the review workspace (SYSTEM_4 E5b) — the AI was checked and is right; nothing changed. */
  kind: 'value' | 'verdict' | 'confirm';
  item: string;
  label: string;
  aiValue: string | number | boolean | null;
  aiConfidence: number | null;
  correctedValue: string | number | boolean | null;
  reason: string;
  wrongStep: WrongStep | null; // null for a confirmation
  page: string | null;
  createdBy: string;
  trusted: boolean;
  trustedBy: string | null;
  trustedAt: string | null;
  createdAt: string;
  applied: boolean; // still in force — false once the case was read again (e.g. the customer sent new documents)
}

// A correction in force, as kept on the case (extractedFields.corrections): one per item, with the voucher numbers as they
// are now. aiValue: the AI's first value, also after a second correction.
export interface AppliedCorrection {
  id: string;
  kind: 'value' | 'verdict';
  item: string;
  label: string;
  aiValue: string | number | boolean | null;
  corrected: string | number | boolean | null;
}

export interface CorrectionsInfo {
  allowed: boolean; // a member or document finding holds the case
  options: CorrectionOption[];
  list: Correction[];
}

export interface OverrideCaseResponse {
  caseId: string;
  previousStatus: string;
  currentStatus: string;
}

export interface ResetCaseResponse {
  caseId: string;
  previousStatus: string;
  currentStatus: string;
  clearedFields: string[];
}

// Case status catalog (GET /api/cases/statuses — ulink-api modules/case-status/catalog.js). Codes stay
// internal; the console shows label / description and groups by module / group.
export type StatusGroup = 'in_progress' | 'waiting_customer' | 'needs_review' | 'done' | 'failed' | 'closed';

export interface CaseStatusInfo {
  module: string;
  group: StatusGroup;
  label: string;
  description: string;
}

export interface CaseStatusCatalog {
  statuses: Record<string, CaseStatusInfo>;
  modules: { id: string; label: string }[];
  groups: { id: StatusGroup; label: string }[];
}

// GET /api/cases/review-queue — cases a person should look at (ulink-api modules/review-queue/queue.js).
export interface ReviewQueueItem extends PolicyNames {
  id: string;
  source: Source;
  currentStatus: string;
  claimNo: string | null;
  tpaCaseNumber: string | null;
  recognizedType: string | null;
  createdAt: string;
  updatedAt: string;
  /** Most serious reason, e.g. "Data mismatch". */
  reason: string;
  claim: CaseClaim | null;
  /** Working days since its last change; overdue past the STP-settings limit (SYSTEM_4 E4-19 / E6). */
  waitingWorkingDays?: number;
  overdue?: boolean;
  /** What to check first. */
  check: string;
  reasons: string[];
  pointCount: number;
}

/** More cases wait than a page loads (oldest first): searched on the server, so a search still finds the others. */
export interface Capped {
  at: number;
  of: number;
}

export interface ReviewQueueResponse {
  items: ReviewQueueItem[];
  counts: Record<string, number>;
  total: number;
  capped: Capped | null;
}

// GET /api/cases/approvals — non-STP claims waiting for JD3 to approve in IAS.
export interface ApprovalItem extends PolicyNames {
  id: string;
  source: Source;
  currentStatus: string;
  claimNo: string | null;
  tpaCaseNumber: string | null;
  recognizedType: string | null;
  createdAt: string;
  updatedAt: string;
  /** "Decision: what to check" — the AI's review points for this claim. */
  reviewPoints: string[];
  claim: CaseClaim | null;
  waitingWorkingDays?: number;
  overdue?: boolean;
}

export interface ApprovalsResponse {
  items: ApprovalItem[];
  total: number;
  capped: Capped | null;
}

// The Reviewed page (SYSTEM_5 review lane, ulink-api controllers/cases/reviewedController.js): a case a person decided
// that the review lane is checking again.
export interface ReviewedItem extends PolicyNames {
  id: string;
  source: 'EMAIL' | 'API';
  currentStatus: string;
  statusLabel: string;
  claimNo: string | null;
  tpaCaseNumber: string | null;
  decidedAt: string;
  decidedBy: string | null;
  /** The decision's case history line, e.g. "Checked again from the document check by …". */
  decision: string | null;
  waitingMinutes: number;
  /** Waiting longer than highlightMinutes. */
  highlighted: boolean;
  lastRound: { state: 'running' | 'waiting' | 'failed'; job?: string; error?: string | null };
}

export interface ReviewedResponse {
  items: ReviewedItem[];
  /** API cases waiting for the review lane, whoever sees them (the lane's health). */
  waitingApi: number;
  total: number;
  highlighted: number;
  /** When the review lane last ran (null: never). */
  lastRoundAt: string | null;
  /** A review round is working now. */
  lastRoundRunning: boolean;
  highlightMinutes: number;
}

// A saved claim choice's voucher (ulink-api preparationReview.js voucherKey): a choice applies only to that voucher.
export interface SavedVoucherKey {
  subtotal: number | null;
  date: string | null;
  voucherType: string | null;
}
