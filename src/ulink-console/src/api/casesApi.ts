import { request } from './client';
import type { ApprovalsResponse, CaseClaim, Correction, DiagnosisCandidate, EmailDraft, TimelineEntry, WrongStep, CaseListQuery, CaseOverview, ReviewQueueResponse, CaseStatusCatalog, GetCaseResponse, ListCasesResponse, LlmCall, OverrideCaseResponse, ResetCaseResponse, ReviewedResponse } from '../types/case';
import type { Source } from '../types/pipeline';

export function listCases(query: CaseListQuery = {}): Promise<ListCasesResponse> {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined && value !== '') params.set(key, String(value));
  }
  const qs = params.toString();
  return request<ListCasesResponse>(`/api/cases${qs ? `?${qs}` : ''}`);
}

// The waiting-list endpoints' query: ?source= and ?q= (searched on the server, so every waiting case is found).
const listQuery = (source?: Source, q?: string) => {
  const qs = new URLSearchParams({ ...(source ? { source } : {}), ...(q ? { q } : {}) }).toString();
  return qs ? `?${qs}` : '';
};

export function getReviewQueue(source?: Source, q?: string): Promise<ReviewQueueResponse> {
  return request<ReviewQueueResponse>(`/api/cases/review-queue${listQuery(source, q)}`);
}

// The Reviewed page (SYSTEM_5 review lane): cases a person decided that the review lane is checking again.
export function getReviewed(source?: Source): Promise<ReviewedResponse> {
  return request<ReviewedResponse>(`/api/cases/reviewed${source ? `?source=${source}` : ''}`);
}

// Run the review lane now for these cases, first (1 to 20, super admin). queued: a round was busy, they run next.
export function runReviewed(caseIds: string[]): Promise<{ started: boolean; queued?: boolean; skipped?: string }> {
  return request(`/api/cases/reviewed/run`, { method: 'POST', body: JSON.stringify({ caseIds }) });
}

export function getApprovals(source?: Source, q?: string): Promise<ApprovalsResponse> {
  return request<ApprovalsResponse>(`/api/cases/approvals${listQuery(source, q)}`);
}

export function getCaseOverview(source?: Source, company?: string): Promise<CaseOverview> {
  const qs = new URLSearchParams({ ...(source ? { source } : {}), ...(company ? { company } : {}) }).toString();
  return request<CaseOverview>(`/api/cases/overview${qs ? `?${qs}` : ''}`);
}

/** The flows this user may see (the Users page). */
export function getMySources(): Promise<{ sources: Source[] }> {
  return request('/api/cases/my-sources');
}

/** Every company that has a case (the company filter); AYAS = individual policies. */
export function getCompanies(source?: Source): Promise<{ companies: string[] }> {
  return request(`/api/cases/companies${listQuery(source)}`);
}

export function getCaseStatuses(): Promise<CaseStatusCatalog> {
  return request<CaseStatusCatalog>('/api/cases/statuses');
}

export function getCase(id: string): Promise<GetCaseResponse> {
  return request<GetCaseResponse>(`/api/cases/${id}`);
}

// The case's single timeline, newest first (SYSTEM_4 E4-24).
export function getTimeline(id: string): Promise<{ entries: TimelineEntry[] }> {
  return request(`/api/cases/${id}/timeline`);
}

// The AI calls made for one case (casesController.js::getLlmCalls, SYSTEM_4 E4-26).
export function getLlmCalls(id: string): Promise<{ calls: LlmCall[] }> {
  return request<{ calls: LlmCall[] }>(`/api/cases/${id}/llm-calls`);
}

// Try a case IAS or the console refused again: back one step, the next pipeline run does the rest (any logged-in user).
export function retryCase(id: string, action: string, comment: string): Promise<{ caseId: string; previousStatus: string; currentStatus: string }> {
  return request(`/api/cases/${id}/retry`, { method: 'POST', body: JSON.stringify({ action, comment }) });
}

// Close a stuck case that was finished outside the system, or reopen it (super admin). IAS is not changed.
export function closeCase(id: string, comment: string): Promise<{ caseId: string; previousStatus: string; currentStatus: string }> {
  return request(`/api/cases/${id}/close`, { method: 'POST', body: JSON.stringify({ comment }) });
}

export function reopenCase(id: string, comment: string): Promise<{ caseId: string; previousStatus: string; currentStatus: string }> {
  return request(`/api/cases/${id}/reopen`, { method: 'POST', body: JSON.stringify({ comment }) });
}

// The claim preparation stop (API_PREPARATION_REVIEW): a person decides the diagnosis code and/or voucher benefits the AI
// wasn't sure of; claim preparation then uses them (super admin). voucher: 0-based.
export function choosePreparation(
  id: string,
  choice: {
    diagCode?: string;
    benefits: { voucher: number; benefitType: string; benefitHead: string | null }[];
    // A voucher's manual rejection (vitamins / supplements); amount null = none on that voucher.
    rejections: { voucher: number; amount: number | null; remark: string | null }[];
    comment: string;
    // Saved with corrections: the choices are kept and the case does not move (the corrections move it).
    recheck?: boolean;
    // Vouchers removed in the same save (0-based, UAT 17/11): they need no choice.
    removing?: number[];
  }
): Promise<{ caseId: string; currentStatus: string }> {
  return request(`/api/cases/${id}/preparation`, { method: 'POST', body: JSON.stringify(choice) });
}

// Choose the benefit head the AI was unsure of, before the documents (SYSTEM_5 member balance phase C, ulink-api
// benefitController.js). recheck: saved with corrections, which then move the case back to the member check.
export function chooseBenefit(
  id: string,
  choice: { benefits: { voucher: number; benefitType: string; benefitHead: string | null }[]; comment: string; recheck?: boolean }
): Promise<{ caseId: string; currentStatus: string }> {
  return request(`/api/cases/${id}/benefit`, { method: 'POST', body: JSON.stringify(choice) });
}

// ICD-10 codes nearest to a text — an exact scan, several seconds.
export function searchDiagnosis(id: string, text: string): Promise<{ candidates: DiagnosisCandidate[] }> {
  return request(`/api/cases/${id}/diagnosis-candidates?text=${encodeURIComponent(text)}`);
}

// ICD-10 codes or descriptions that contain the text (autocomplete) — fast, a plain text match.
export function suggestDiagnosis(id: string, text: string): Promise<{ candidates: DiagnosisCandidate[] }> {
  return request(`/api/cases/${id}/diagnosis-candidates?match=text&text=${encodeURIComponent(text)}`);
}

// finding: why the check was wrong (an id from the case's override.findings). Who overrode is the
// logged-in user (the API reads it from the token).
export function overrideCase(id: string, reason: string, finding: string): Promise<OverrideCaseResponse> {
  return request<OverrideCaseResponse>(`/api/cases/${id}/override`, {
    method: 'POST',
    body: JSON.stringify({ reason, finding }),
  });
}

// Correct one value the AI read or one check's verdict (correctionsController.js, SYSTEM_4 E4-12); the case is checked
// again from the member check. value: kind=value; passed: kind=verdict.
// "Save all and check again" (review workspace): every change at once — all saved or none — and the case checked once.
// askCustomer / requestLines (SYSTEM_5 review actions 4.9, 4.10): Ask the customer and the reviewer's own lines, same save.
export function createCorrections(
  id: string,
  items: { kind: 'value' | 'verdict'; item: string; value?: string; passed?: boolean; reason: string; wrongStep: WrongStep }[],
  askCustomer: { item: string; reason: string }[] = [],
  requestLines: string[] = []
): Promise<{ caseId: string; currentStatus: string }> {
  return request(`/api/cases/${id}/corrections/batch`, { method: 'POST', body: JSON.stringify({ items, askCustomer, requestLines }) });
}

// "✓ Right" (review workspace, SYSTEM_4 E5b): the AI's value or verdict was checked and is right — learning data only.
export function confirmFinding(id: string, kind: 'value' | 'verdict', item: string, reason?: string): Promise<{ confirmation: Correction }> {
  return request(`/api/cases/${id}/confirmations`, { method: 'POST', body: JSON.stringify({ kind, item, reason }) });
}

// A second person agrees with a correction, so it may teach the AI later (super admin, not the one who made it).
export function trustCorrection(id: string, feedbackId: string): Promise<{ correction: Correction }> {
  return request(`/api/cases/${id}/corrections/${feedbackId}/trust`, { method: 'POST' });
}

// The case to review next (review workspace, SYSTEM_4 E4-20): the next in queue order after `after`, not held by
// someone else; both sources unless one is given.
export function getNextCase(after: string, source?: Source): Promise<{ id: string | null }> {
  return request(`/api/cases/next?${new URLSearchParams({ after, ...(source ? { source } : {}) })}`);
}

// "Being reviewed by me" (claimController.js, SYSTEM_4 E4-22). takeOver + comment: from someone else.
export function claimCase(id: string, takeOver = false, comment = ''): Promise<{ claim: CaseClaim }> {
  return request(`/api/cases/${id}/claim`, { method: 'POST', body: JSON.stringify({ takeOver, comment }) });
}

export function releaseCase(id: string): Promise<{ released: boolean }> {
  return request(`/api/cases/${id}/release`, { method: 'POST' });
}

// Always rewinds to READY_FOR_DOCUMENT_READING (the only target the console exposes) — see
// A case held by the switch "hold the missing-documents email when the AI is unsure": a person checked
// and the documents really are missing — send the customer the request (casesController.js::releaseMissingDocuments).
// Upload the documents the customer sent to the IAS console (casesController.js::uploadCaseDocuments, SYSTEM_4 E4-04).
// files: base64 data; comment: required, kept in the case history.
export function uploadCaseDocuments(
  id: string,
  comment: string,
  files: { filename: string; contentType: string; data: string }[]
): Promise<{ caseId: string; currentStatus: string; files: string[] }> {
  return request(`/api/cases/${id}/documents`, { method: 'POST', body: JSON.stringify({ comment, files }) });
}

// comment: what the person checked — required, kept in the case history (SYSTEM_4 E4-11).
export function releaseMissingDocuments(id: string, comment: string): Promise<{ caseId: string; currentStatus: string }> {
  return request(`/api/cases/${id}/release-missing-documents`, { method: 'POST', body: JSON.stringify({ comment }) });
}

// The reviewer checklist of a case (SYSTEM_4 E4-28, E4-29): add new lines, remove open ones (ids); the case waits for
// documents and the team contacts the customer.
export function requestInformation(id: string, add: string[], remove: string[], comment: string): Promise<{ caseId: string; currentStatus: string }> {
  return request(`/api/cases/${id}/request-information`, { method: 'POST', body: JSON.stringify({ add, remove, comment }) });
}

// One reviewer checklist line is done — its documents arrived (SYSTEM_4 E4-29).
export function markRequestDone(id: string, requestId: string, comment: string): Promise<{ requestId: string }> {
  return request(`/api/cases/${id}/requests/${requestId}/done`, { method: 'POST', body: JSON.stringify({ comment }) });
}

// The customer email as it would read now, to copy (SYSTEM_4 E4-29). lines: the reviewer lines being edited.
// lines null: the open ones saved.
// markedOk: the checklist items being marked OK, not saved yet: the draft leaves them out.
export function getEmailDraft(id: string, lines: string[] | null, markedOk: string[] = []): Promise<EmailDraft> {
  return request(`/api/cases/${id}/email-draft`, { method: 'POST', body: JSON.stringify({ ...(lines ? { lines } : {}), ...(markedOk.length ? { markedOk } : {}) }) });
}

// casesController.js::resetCase. Fails with 409 if the case already has a real IAS claimNo.
// comment: why — required, kept in the case history (SYSTEM_4 E4-11).
export function resetCase(id: string, comment: string): Promise<ResetCaseResponse> {
  return request<ResetCaseResponse>(`/api/cases/${id}/reset`, { method: 'POST', body: JSON.stringify({ comment }) });
}

// Not a fetch wrapper — the browser handles the actual GET itself (opened via
// <a target="_blank">), so it can render the PDF/image with its own native viewer instead of
// this app building one.
// API paths of a case's files — opened with the login token by components/common/FileLink.tsx.
export function attachmentPath(caseId: string, attachmentId: string): string {
  return `/api/cases/${caseId}/attachments/${attachmentId}`;
}

export function documentPath(caseId: string, documentId: string): string {
  return `/api/cases/${caseId}/documents/${documentId}`;
}
