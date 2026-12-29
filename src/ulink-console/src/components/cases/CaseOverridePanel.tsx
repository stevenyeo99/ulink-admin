import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import * as AlertDialog from '@radix-ui/react-alert-dialog';
import { AlertTriangle } from 'lucide-react';
import { overrideCase, releaseMissingDocuments } from '../../api/casesApi';
import { Button } from '../common/Button';
import { useDocumentEmailsOn } from '../../hooks/useDocumentEmailsOn';
import { reasonProblem } from '../../lib/correctionDraft';
import type { AssessmentSummary, CaseDetail, CaseOverrideInfo } from '../../types/case';

/**
 * "Override and continue" — for when the AI flagged the document or member check wrongly. The reviewer
 * says why the check was wrong and writes a reason; the case then carries on exactly as if the check
 * had passed. Which cases qualify is decided by the API (modules/case-override/override.js).
 */
export function CaseOverridePanel({
  caseRecord,
  override,
  summary,
  onSaved,
  heldActions = true,
  unsaved = false,
  closed = false,
}: {
  /** After a save: what happened, for the page to show. */
  onSaved?: (message: string) => void;
  caseRecord: CaseDetail;
  override: CaseOverrideInfo;
  summary: AssessmentSummary;
  /** The "send the request to the customer" block. The review page shows it only where the request alone waits
   * (API_REQUEST_REVIEW; owner, 2026-12-29). At a document check, "Review and save" there checks the case again, and the
   * list to send is known only after that check (owner, 2026-12-14). */
  heldActions?: boolean;
  /** The page has changes that are not saved: they can change the list, so the request cannot be sent yet. */
  unsaved?: boolean;
  /** Starts closed (review page, owner 2026-11-16): the per-finding decisions are the main path there. */
  closed?: boolean;
}) {
  const queryClient = useQueryClient();
  const [finding, setFinding] = useState('');
  const [reason, setReason] = useState('');
  const [confirmOpen, setConfirmOpen] = useState(false);

  const mutation = useMutation({
    mutationFn: () => overrideCase(caseRecord.id, reason.trim(), finding),
    onSuccess: () => {
      setConfirmOpen(false);
      onSaved?.('Saved. The case continues on the next pipeline run.');
      for (const key of ['case', 'cases', 'review-queue', 'cases-overview', 'approvals']) queryClient.invalidateQueries({ queryKey: [key] });
    },
  });

  // A request to the customer alone waits for a person (API_REQUEST_REVIEW, owner 2026-12-14): send it is the one action,
  // unless the member replied without files to a suspended claim: then the override passes it (owner, 2026-12-21).
  const requestOnly = caseRecord.currentStatus === 'API_REQUEST_REVIEW';
  if (requestOnly && !override.allowed) {
    return heldActions && (
      <section className="mb-6 rounded-xl2 border border-ulink-orange/25 bg-white/80 p-5 shadow-glass backdrop-blur-xl">
        <HeldEmailActions caseRecord={caseRecord} onSaved={onSaved} unsaved={unsaved} />
      </section>
    );
  }

  if (!override.allowed) {
    // An overridable status that is blocked for a reason (e.g. member not in IAS) — say why.
    return override.reason ? (
      <section className="mb-6 rounded-xl2 border border-slate-900/10 bg-white/80 p-5 shadow-glass backdrop-blur-xl">
        <h2 className="mb-1 text-sm font-semibold text-slate-800">Override not available</h2>
        <p className="text-sm text-slate-600">{override.reason}</p>
      </section>
    ) : null;
  }

  const isMemberCheck = caseRecord.currentStatus.endsWith('MEMBER_REVIEW_REQUIRED');
  // Every request to the customer waits for a person (owner, 2026-12-14): the customer hasn't been emailed.
  const isHeld = caseRecord.currentStatus.endsWith('DOCUMENTS_REVIEW') || requestOnly;
  // Passed, but the AI was unsure (SYSTEM_4 E4-09): the person confirms what the AI read, rather than overriding it.
  const isUnsurePass = caseRecord.currentStatus.endsWith('DOCUMENTS_UNSURE');
  const action = isUnsurePass ? 'Confirm and continue' : 'Override and continue';
  const checkName = isMemberCheck ? 'member check' : 'document check';
  // A bank mismatch is a payment risk even when another problem was found first.
  const memberResult = caseRecord.memberVerifyResult;
  const paymentRisk = [memberResult?.reasonCode, ...(memberResult?.issues ?? []).map((i) => i.reasonCode)].includes('BANK_DETAILS_MISMATCH');
  // The API refuses a reason under 10 characters (SYSTEM_5 review actions): say so before the confirm dialog.
  const reasonShort = reasonProblem(reason);
  const canSubmit = finding !== '' && !reasonShort && !mutation.isPending;
  const missing = caseRecord.documentCheckResult?.issues ?? [];

  const startClosed = closed && !isUnsurePass;
  const Wrap = startClosed ? 'details' : 'section';
  const held = isHeld && heldActions && <HeldEmailActions caseRecord={caseRecord} onSaved={onSaved} unsaved={unsaved} canPass />;
  return (
    <>
    {startClosed && held}
    <Wrap className="mb-6 rounded-xl2 border border-ulink-orange/25 bg-white/80 p-5 shadow-glass backdrop-blur-xl">
      {!startClosed && held}
      {startClosed ? <summary className="cursor-pointer text-sm font-semibold text-slate-800">{action} (the whole {checkName})</summary> : <h2 className="text-sm font-semibold text-slate-800">{action}</h2>}
      <p className="mb-4 mt-1 text-sm text-slate-600">
        {isUnsurePass
          ? "The documents passed, but the AI wasn't sure about the review points on this page, or a person asked for something the AI can't check. Check them against the documents; if they're right, confirm and the case continues. Confirming also marks the requested lines done."
          : `If the AI flagged the ${checkName} wrongly, you can let the case continue as if it had passed.`}{' '}
        Your name, your choice below and your reason are kept in the case history.
      </p>

      <label className="mb-3 block">
        <span className="mb-1 block text-sm font-medium text-slate-700">{isUnsurePass ? 'What did you find?' : 'Why was the check wrong?'}</span>
        <select
          value={finding}
          onChange={(e) => setFinding(e.target.value)}
          className="w-full rounded-lg border border-slate-900/10 bg-white px-3 py-2 text-sm text-slate-800 outline-none focus:border-ulink-orange focus:ring-2 focus:ring-ulink-orange/20"
        >
          <option value="">Choose one</option>
          {Object.entries(override.findings).map(([id, label]) => (
            <option key={id} value={id}>
              {label}
            </option>
          ))}
        </select>
      </label>
      {/* Quick reasons (SYSTEM_5 review actions 4.7): one click fills the reason, the reviewer can add to it. */}
      <p className="mb-1 text-xs font-medium text-slate-600">Pick a reason, or write your own</p>
      <div className="mb-2 flex flex-wrap gap-2">
        {(isUnsurePass
          ? ['Checked against the documents: the AI read them right.', 'The requested lines are done: the documents arrived.']
          : ['The documents are complete. The AI was wrong.', 'IAS was fixed. The member details now match.', 'Accepted as an exception after review.']
        ).map((text) => (
          <button
            key={text}
            type="button"
            onClick={() => setReason(text)}
            aria-pressed={reason === text}
            className={`rounded-full border px-3 py-1 text-left text-[13px] ${reason === text ? 'border-ulink-orange bg-ulink-orange/10 text-slate-900' : 'border-slate-900/15 bg-white text-slate-700 hover:border-ulink-orange/60'}`}
          >
            {text}
          </button>
        ))}
      </div>
      <label className="mb-4 block">
        <span className="mb-1 block text-sm font-medium text-slate-700">Reason (required)</span>
        <textarea
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          rows={3}
          placeholder="e.g. The medical record on page 3 is readable; the AI misread it."
          className="w-full rounded-lg border border-slate-900/10 px-3 py-2 text-sm outline-none focus:border-ulink-orange focus:ring-2 focus:ring-ulink-orange/20"
        />
      </label>
      {reason.trim() !== '' && reasonShort && <p className="-mt-2 mb-3 text-xs text-amber-700">{reasonShort}</p>}

      <AlertDialog.Root open={confirmOpen} onOpenChange={setConfirmOpen}>
        <AlertDialog.Trigger asChild>
          <Button disabled={!canSubmit}>{action}</Button>
        </AlertDialog.Trigger>
        <AlertDialog.Portal>
          <AlertDialog.Overlay className="fixed inset-0 z-40 bg-slate-900/30 backdrop-blur-sm" />
          <AlertDialog.Content className="fixed left-1/2 top-1/2 z-50 w-full max-w-md -translate-x-1/2 -translate-y-1/2 rounded-xl2 bg-white p-5 shadow-glass">
            <AlertDialog.Title className="text-sm font-semibold text-slate-900">{isUnsurePass ? `Confirm the ${checkName}?` : `Skip the ${checkName}?`}</AlertDialog.Title>
            <AlertDialog.Description asChild>
              <div className="mt-2 space-y-3 text-sm text-slate-600">
                {summary.reviewPoints.length > 0 && (
                  <div>
                    <p className="mb-1">{isUnsurePass ? 'These points are confirmed:' : 'These points will be skipped:'}</p>
                    <ul className="list-disc space-y-0.5 pl-5">
                      {summary.reviewPoints.map((p) => (
                        <li key={`${p.decision}-${p.reason}`}>
                          {p.decision}: {p.reason}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
                {!isMemberCheck && missing.length > 0 && (
                  <p className="flex gap-2 rounded-lg bg-amber-50 p-2 text-amber-800">
                    <AlertTriangle size={16} className="mt-0.5 shrink-0" />
                    The document check found missing: {missing.join('; ')}. Override only if they are not missing: the claim then goes to IAS as complete.
                  </p>
                )}
                {paymentRisk && (
                  <p className="flex gap-2 rounded-lg bg-red-50 p-2 text-red-700">
                    <AlertTriangle size={16} className="mt-0.5 shrink-0" />
                    The bank details don't match IAS. Make sure the payment will go to the right account before continuing.
                  </p>
                )}
                <p>The case continues on the next pipeline run. This is logged permanently and can't be undone automatically.</p>
              </div>
            </AlertDialog.Description>
            <div className="mt-4 flex justify-end gap-2">
              <AlertDialog.Cancel asChild>
                <Button variant="ghost">Cancel</Button>
              </AlertDialog.Cancel>
              <Button onClick={() => mutation.mutate()} disabled={mutation.isPending}>
                {mutation.isPending ? 'Saving…' : action}
              </Button>
            </div>
            {mutation.isError && <p className="mt-3 text-sm text-red-600">{(mutation.error as Error).message}</p>}
          </AlertDialog.Content>
        </AlertDialog.Portal>
      </AlertDialog.Root>
    </Wrap>
    </>
  );
}

/**
 * The customer has NOT been asked yet: every request to the customer for documents waits for a person (owner,
 * 2026-12-14). At a document check (DOCUMENTS_REVIEW), documentsHeldFor says why; if the documents really are missing,
 * this sends the request the check prepared, and if they are fine, the override below is the other choice. An API
 * request alone (API_REQUEST_REVIEW) has only this action, except a reminder after a suspended claim, which the override
 * can pass (canPass, owner 2026-12-21).
 */
function HeldEmailActions({ caseRecord, onSaved, unsaved, canPass = false }: { caseRecord: CaseDetail; onSaved?: (message: string) => void; unsaved: boolean; canPass?: boolean }) {
  const caseId = caseRecord.id;
  const queryClient = useQueryClient();
  const requestOnly = caseRecord.currentStatus === 'API_REQUEST_REVIEW';
  const heldFor = (requestOnly ? caseRecord.heldRequest?.heldFor : caseRecord.documentsHeldFor) ?? [];
  // What the customer is asked: the reviewer's own open lines too.
  const lines = caseRecord.documentCheckResult?.checklist?.find((c) => c.code === 'PERSON_REQUEST')?.requests?.map((r) => r.text) ?? [];
  const missing = (requestOnly ? caseRecord.heldRequest?.issues : [...(caseRecord.documentCheckResult?.issues ?? []), ...lines]) ?? [];
  const emailsOn = useDocumentEmailsOn();
  const [comment, setComment] = useState('');
  const release = useMutation({
    mutationFn: () => releaseMissingDocuments(caseId, comment.trim()),
    onSuccess: () => {
      onSaved?.(emailsOn ? 'Saved. The request goes to the customer on the next pipeline run.' : 'Saved. The case continues; the customer is not emailed.');
      for (const key of ['case', 'cases', 'review-queue', 'cases-overview']) queryClient.invalidateQueries({ queryKey: [key] });
    },
  });
  // Every line of the request is marked done: nothing to send (the Next box says what to do).
  if (requestOnly && caseRecord.heldRequest && !missing.length) return null;
  return (
    <div className="mb-5 rounded-lg border border-ulink-orange/30 bg-ulink-orange/5 p-4">
      <h2 className="text-sm font-semibold text-slate-800">Check before the customer is asked{requestOnly ? '' : ' for documents'}</h2>
      <p className="mt-1 text-sm text-slate-600">
        The case waits for you: {heldFor.length ? heldFor.join('; ') : 'documents are missing'}. The customer has not been asked yet.
      </p>
      {missing.length > 0 && <p className="mt-1 text-sm text-slate-700">Missing: {missing.join('; ')}.</p>}
      <p className="mb-3 mt-1 text-sm text-slate-600">
        {!requestOnly ? 'Look at the documents: if they really are missing, send the request; if they are fine, override the check instead.'
          : canPass ? "Read the customer's reply: if documents are still missing, send the request again; if the reply is enough, override the check instead. To ask something new, use Ask for more information below: it replaces this request."
          : 'Read the request, then send it to the customer. To add a question, use Ask for more information below: it replaces this request.'}
        {!emailsOn && <b className="mt-1 block font-semibold text-amber-800">Emails to the customer for documents are switched off (System settings). The case continues, but you must ask the customer yourself.</b>}
      </p>
      <label className="mb-3 block">
        <span className="mb-1 block text-sm font-medium text-slate-700">What did you check?</span>
        <textarea
          value={comment}
          onChange={(e) => setComment(e.target.value)}
          rows={2}
          placeholder="e.g. Checked page 3 — the medical report really is missing."
          className="w-full rounded-lg border border-slate-900/10 px-3 py-2 text-sm outline-none focus:border-ulink-orange focus:ring-2 focus:ring-ulink-orange/20"
        />
      </label>
      <Button onClick={() => release.mutate()} disabled={unsaved || release.isPending || comment.trim().length < 3}>
        {release.isPending ? 'Saving…' : `${requestOnly ? '' : 'Documents are missing — '}${emailsOn ? 'send the request to the customer' : 'continue without an email'}`.replace(/^./, (c) => c.toUpperCase())}
      </Button>
      {unsaved
        ? <p className="mt-2 text-sm text-amber-800">You have changes on this page that are not saved. Save or undo them first.</p>
        : comment.trim().length < 3 && <p className="mt-2 text-sm text-slate-600">Write what you checked first, then you can press the button.</p>}
      {release.isError && <p className="mt-2 text-sm text-red-600">{(release.error as Error).message}</p>}
    </div>
  );
}
