import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Pencil, Stethoscope } from 'lucide-react';
import { choosePreparation, createCorrections, searchDiagnosis, suggestDiagnosis } from '../../api/casesApi';
import { useDocumentEmailsOn } from '../../hooks/useDocumentEmailsOn';
import type { PendingCorrections } from '../../lib/correctionDraft';
import { Button } from '../common/Button';
import { ReasonText } from '../common/ReasonText';
import { QuickReasons } from '../review/QuickReasons';
import { reasonProblem } from '../../lib/correctionDraft';
import type { BenefitCandidate, CaseDetail, DiagnosisCandidate } from '../../types/case';

const selectClass =
  'w-full rounded-lg border border-slate-900/10 bg-white px-2.5 py-1.5 text-sm text-slate-800 outline-none focus:border-ulink-orange focus:ring-2 focus:ring-ulink-orange/20';
const percent = (c: number | null | undefined) => (typeof c === 'number' ? ` (${Math.round(c * 100)}%)` : '');
const named = (code: string | null | undefined, desc: string | null | undefined) => (code ? `${code}${desc ? ` ${desc}` : ''}` : '(none)');

type Choice = { type: string; head: string };
// A voucher's manual rejection as typed; removed: no rejection on this voucher.
type Rejection = { amount: string; remark: string; removed: boolean };
const DOCUMENT_STOPS = ['API_DOCUMENTS_REVIEW', 'API_DOCUMENTS_UNSURE'];
const money = (n: number | null | undefined) => (typeof n === 'number' ? n.toLocaleString('en-US') : '—');

/**
 * Step 2 of 2 — the claim preparation stop (API_PREPARATION_REVIEW, ulink-api preparationController.js): the AI wasn't
 * sure of the diagnosis code or of a voucher's benefit. What needs a person is open; what the AI was sure of is folded
 * and can still be changed. A benefit is a type, then a head under it, from the member's own plan; vouchers on one claim
 * may have different types. With vitamins / supplements on the claim, each voucher's manual rejection (IAS man_rej set 1:
 * amount and remark) can be edited, removed or added on any voucher (Add shows on every claim) — the vouchers the AI
 * was unsure of must be set.
 * One comment, one save; claim preparation then runs again with these. Super admin.
 */
// corrections: the review page's corrections not saved yet (review workspace only). Saved with these choices in one save:
// the choices first, kept without moving the case (recheck), then the corrections, which check the case again from the
// document check; claim preparation then uses the choices and does not stop again unless a corrected voucher needs one.
// oneReview: the review page at the document stop with a ready preview (its claimAtDocumentStop): the document decisions
// above are saved here, with the claim choices. requestLines: new request lines typed in the findings, not saved yet.
// onSaved: decisions is true when the document decisions above were saved too (their drafts are done).
export function PreparationReviewPanel({ caseRecord, corrections, oneReview = false, requestLines = [], onSaved }: { caseRecord: CaseDetail; corrections?: PendingCorrections; oneReview?: boolean; requestLines?: string[]; onSaved?: (message: string, decisions?: boolean) => void }) {
  const queryClient = useQueryClient();
  // At the document stop (UAT 17/11): the preview the document check ran. Only the choices are saved here; the case moves
  // with the document decision above, and claim preparation then uses them.
  const atDocumentStop = DOCUMENT_STOPS.includes(caseRecord.currentStatus);
  const preview = caseRecord.preparationPreview;
  const meta = atDocumentStop ? (preview?.claimPrepMeta ? { ...preview.claimPrepMeta, review: preview.review ?? undefined } : null) : caseRecord.claimPrepMeta;
  const review = meta?.review ?? { diagnosis: false, vouchers: [] };
  const flaggedRejections = review.rejections ?? [];
  const diagnosis = meta?.diagnosis;
  // The AI's own pick: after a person's choice, pick is theirs and the AI's is aiPick (absent on older claims).
  const aiCode = (diagnosis?.aiPick !== undefined ? diagnosis.aiPick : diagnosis?.pick) as DiagnosisCandidate | null | undefined;
  // The code came from the doctor's note; otherFormPick: the claim form clearly gives another one.
  const fromNote = diagnosis?.fromMedicalRecord;
  const lines = meta?.lines ?? [];
  // The member's plan: every line carries the same candidate list (benefitPicker.js).
  const plan = (lines.find((l) => l.candidates?.length)?.candidates ?? []) as BenefitCandidate[];
  const types = plan.filter((c, i) => plan.findIndex((o) => o.type === c.type) === i);
  const headsOf = (type: string) => plan.filter((c) => c.type === type && c.head);

  // At the document stop, the choices saved after the preview (UAT 17/11): shown read-only and counted as decided, as
  // claim preparation will use them. Not copied into the form: only what the person changes now is sent (the API keeps
  // the rest). The API sends only the choices that still apply (caseView.js stillApplies, the save's own rules).
  const saved = atDocumentStop ? caseRecord.preparationChoice ?? null : null;
  const savedDiagnosis = saved?.diagnosis ?? null;
  const savedBenefit = (i: number) => saved?.benefits?.find((b) => b.voucher === i);
  const savedRejection = (i: number) => saved?.rejections?.find((r) => r.voucher === i);
  const [code, setCode] = useState('');
  const [changeDiagnosis, setChangeDiagnosis] = useState(review.diagnosis && !savedDiagnosis);
  const [text, setText] = useState('');
  const [choices, setChoices] = useState<Record<number, Choice>>({});
  const [showSure, setShowSure] = useState(false);
  const [comment, setComment] = useState('');
  // Flagged vouchers start open with the AI's rejection, if any, to check; not one with a saved rejection.
  const [rejections, setRejections] = useState<Record<number, Rejection>>(() => Object.fromEntries(flaggedRejections.filter((i) => !savedRejection(i)).map((i) => {
    const ai = meta?.lines[i]?.vitamin?.ai;
    return [i, { amount: ai?.vitamin_exclude_amount != null ? String(ai.vitamin_exclude_amount) : '', remark: ai?.vitamin_remark ?? '', removed: false }];
  })));
  const search = useMutation({ mutationFn: () => searchDiagnosis(caseRecord.id, text.trim()) });
  // Autocomplete: 300 ms after the person stops typing, codes or descriptions that contain the text.
  const [typed, setTyped] = useState('');
  useEffect(() => {
    const timer = setTimeout(() => setTyped(text.trim()), 300);
    return () => clearTimeout(timer);
  }, [text]);
  const suggest = useQuery({
    queryKey: ['icd10-suggest', caseRecord.id, typed],
    queryFn: () => suggestDiagnosis(caseRecord.id, typed),
    enabled: typed.length >= 2,
    staleTime: 60_000,
  });
  // A code picked from the suggestions joins the list below, chosen.
  const [picked, setPicked] = useState<DiagnosisCandidate | null>(null);
  const fixes = atDocumentStop && !oneReview ? [] : corrections?.items ?? [];
  const asks = oneReview ? corrections?.asks ?? [] : [];
  // Vouchers removed in the same save (UAT 17/11): no claim choice is needed or sent for them.
  const removing = fixes.map((f) => f.item.match(/^invoices\.items\.(\d+)\.remove$/)?.[1]).filter((n): n is string => n != null).map(Number);
  const newLines = oneReview ? requestLines : [];
  const documentDecisions = fixes.length + asks.length + newLines.length;
  const emailsOn = useDocumentEmailsOn();
  const sendsRequest = documentDecisions > 0 && emailsOn && Boolean(corrections?.sendsRequest);
  const save = useMutation({
    mutationFn: async () => {
      const choice = {
        ...(code ? { diagCode: code } : {}),
        benefits: Object.entries(choices).filter(([i]) => !removing.includes(Number(i))).map(([i, c]) => ({ voucher: Number(i), benefitType: c.type, benefitHead: c.head || null })),
        rejections: Object.entries(rejections).filter(([i]) => !removing.includes(Number(i))).map(([i, r]) => ({ voucher: Number(i), amount: r.removed ? null : Number(r.amount), remark: r.removed ? null : r.remark.trim() })),
        ...(removing.length ? { removing } : {}),
        comment: comment.trim(),
      };
      if (!documentDecisions) return choosePreparation(caseRecord.id, choice);
      // The choices first, kept without moving the case (at the document stop the save never moves it); then the
      // decisions, which check the case again from the document check.
      if (changed) await choosePreparation(caseRecord.id, { ...choice, recheck: true });
      return createCorrections(caseRecord.id, fixes, asks, newLines);
    },
    onSuccess: () => {
      onSaved?.(oneReview && documentDecisions
        ? `Saved. The case is checked again from the document check${changed ? ', then the claim is prepared with your choices' : ''}.`
        : atDocumentStop
        ? 'Claim choices saved. Now decide the document findings above: the claim is prepared with your choices after that.'
        : fixes.length
        ? 'Saved. The case is checked again from the document check on the next pipeline run, then the revision is prepared with your choices.'
        : 'Saved. The revision is prepared with your choices on the next pipeline run.', oneReview && documentDecisions > 0);
      for (const key of ['case', 'cases', 'review-queue', 'reviewed', 'cases-overview', 'approvals']) queryClient.invalidateQueries({ queryKey: [key] });
    },
  });
  if (atDocumentStop && preview?.error) {
    return <p className="mt-4 rounded-lg border border-slate-900/10 bg-white/70 p-3 text-sm text-slate-600">The claim preparation findings are not ready: the AI or IAS did not answer. Claim preparation checks them again after the documents are decided.</p>;
  }
  if ((caseRecord.currentStatus !== 'API_PREPARATION_REVIEW' && !atDocumentStop) || !meta) return null;

  const flagged = review.vouchers;
  const sure = lines.map((_, i) => i).filter((i) => !flagged.includes(i));
  const setChoice = (i: number, c: Choice | null) => setChoices(({ [i]: _old, ...rest }) => (c ? { ...rest, [i]: c } : rest));
  // A voucher choice is complete with a type, and a head when the plan has heads for that type.
  const complete = (c?: Choice) => Boolean(c?.type) && (!headsOf(c!.type).length || Boolean(c!.head));
  const setRejection = (i: number, r: Rejection | null) => setRejections(({ [i]: _old, ...rest }) => (r ? { ...rest, [i]: r } : rest));
  // A rejection is complete when removed, or with an amount above 0 up to the voucher's, and a remark.
  const rejectionProblem = (i: number, r: Rejection) => {
    if (r.removed) return null;
    const amount = Number(r.amount);
    if (!r.amount.trim() || !Number.isFinite(amount) || amount <= 0) return 'an amount above 0';
    if (typeof lines[i]?.subtotal === 'number' && amount > lines[i].subtotal!) return `at most ${money(lines[i].subtotal)}`;
    return r.remark.trim() ? null : 'a remark';
  };
  const missing = [
    // The amount check: decided by a correction (a voucher amount, the claimed amount, or the check marked OK). At the
    // document stop it is a document finding above, decided there.
    ...(review.amount && !fixes.length && !atDocumentStop ? ['the voucher amounts (correct them, or mark the amount check OK)'] : []),
    ...(review.diagnosis && !code && !savedDiagnosis ? ['the diagnosis code'] : []),
    ...flagged.filter((i) => !removing.includes(i) && !complete(choices[i]) && !savedBenefit(i)).map((i) => `voucher ${i + 1}`),
    ...Object.entries(choices).filter(([i, c]) => !removing.includes(Number(i)) && !complete(c)).map(([i]) => `voucher ${Number(i) + 1}`),
    ...Object.entries(rejections).filter(([i]) => !removing.includes(Number(i))).map(([i, r]) => [i, rejectionProblem(Number(i), r)] as const).filter(([, p]) => p)
      .map(([i, p]) => `voucher ${Number(i) + 1} rejection (${p})`),
  ].filter((m, i, all) => all.indexOf(m) === i);
  const changed = Boolean(code) || Object.keys(choices).length > 0 || Object.keys(rejections).length > 0;
  // The one save at the document stop. With document decisions: all decided and complete. The claim must then be fully
  // chosen when the decisions move the case on to claim preparation (a correction or Mark OK), not for an Ask the
  // customer alone (the claim is prepared again with the new documents). Without any (Mark OK saves at once at the unsure
  // stop): the claim choices alone, as before.
  const requireChoices = changed || fixes.length > 0;
  const oneSaveBlocked = documentDecisions
    ? !corrections?.allDecided || (corrections?.notReady ?? 0) > 0 || (requireChoices && missing.length > 0) || (changed && !!reasonProblem(comment))
    : !changed || missing.length > 0 || !!reasonProblem(comment);
  // The vouchers' rows show on a claim with vitamins / supplements (the AI found some, one was rejected, or the AI was
  // unsure); Add shows on every claim, for an item the AI did not flag or that ULINK refers (owner, 2026-10-20).
  const vitaminCase = flaggedRejections.length > 0 || lines.some((l) => l.vitamin?.found === true || l.vitamin?.rejection);
  const rejectionRows = lines.map((_, i) => i).filter((i) => rejections[i] || lines[i].vitamin?.rejection || savedRejection(i));
  const addable = lines.map((_, i) => i).filter((i) => !rejectionRows.includes(i));

  const codes = [aiCode, fromNote?.otherFormPick, picked, savedDiagnosis as DiagnosisCandidate | null, ...((diagnosis?.candidates ?? []) as DiagnosisCandidate[]), ...(search.data?.candidates ?? [])]
    .filter((c): c is DiagnosisCandidate => Boolean(c?.diagCode))
    .filter((c, i, all) => all.findIndex((o) => o.diagCode === c.diagCode) === i);

  const voucherRow = (i: number) => {
    const line = lines[i];
    const ai = (line.aiPick !== undefined ? line.aiPick : line.pick) as { benefitType?: string; benefitHead?: string | null } | null;
    const now = line.pick as typeof ai;
    const c = choices[i];
    const aiName = ai?.benefitType
      ? `${named(ai.benefitType, plan.find((p) => p.type === ai.benefitType)?.typeDesc)} / ${named(ai.benefitHead, plan.find((p) => p.type === ai.benefitType && p.head === ai.benefitHead)?.headDesc)}`
      : 'none';
    const firstChosen = Object.entries(choices).find(([j, other]) => Number(j) !== i && complete(other));
    return (
      <li key={i} className="py-2 text-sm">
        <p className="text-slate-800">
          <span className="font-medium">Voucher {i + 1}</span>
          {line.voucherType ? ` · ${line.voucherType}` : ''}
          {line.subtotal != null ? ` · ${line.subtotal.toLocaleString('en-US')}` : ''}
          <span className="text-slate-500"> — AI: {aiName}{percent(line.confidence)}</span>
          {line.chosen && line.aiPick !== undefined && !savedBenefit(i) && now?.benefitType && <span className="text-ulink-teal-dark"> → chosen: {now.benefitType} / {now.benefitHead ?? '-'}</span>}
          {!c && savedBenefit(i) && <span className="text-ulink-teal-dark"> · saved: {savedBenefit(i)!.benefitType} / {savedBenefit(i)!.benefitHead ?? '-'}</span>}
        </p>
        <ReasonText text={line.reason} label="AI reasoning" />
        {c ? (
          <div className="mt-2 grid gap-2 sm:grid-cols-2">
            <select value={c.type} onChange={(e) => setChoice(i, { type: e.target.value, head: '' })} className={selectClass}>
              <option value="">Benefit type</option>
              {types.map((t) => <option key={t.type} value={t.type}>{named(t.type, t.typeDesc)}</option>)}
            </select>
            <select value={c.head} disabled={!c.type || !headsOf(c.type).length} onChange={(e) => setChoice(i, { ...c, head: e.target.value })} className={selectClass}>
              <option value="">{c.type && !headsOf(c.type).length ? 'No head for this type' : 'Benefit head'}</option>
              {headsOf(c.type).map((h) => <option key={h.head!} value={h.head!}>{named(h.head, h.headDesc)}</option>)}
            </select>
          </div>
        ) : null}
        <div className="mt-2 flex flex-wrap gap-2">
          {!c && (
            <Button size="sm" variant="ghost" aria-label={`${flagged.includes(i) ? 'Choose' : 'Change'} the benefit of voucher ${i + 1}`} onClick={() => setChoice(i, savedBenefit(i) ? { type: savedBenefit(i)!.benefitType, head: savedBenefit(i)!.benefitHead ?? '' } : { type: now?.benefitType ?? '', head: now?.benefitHead ?? '' })} className="border border-ulink-orange bg-white text-ulink-orange-dark shadow-none hover:bg-ulink-orange/10">
              <Pencil size={14} /> {flagged.includes(i) ? 'Choose' : 'Change'}
            </Button>
          )}
          {firstChosen && (
            <Button size="sm" variant="ghost" onClick={() => setChoice(i, firstChosen[1])} className="border border-ulink-orange bg-white text-ulink-orange-dark shadow-none hover:bg-ulink-orange/10">Same as voucher {Number(firstChosen[0]) + 1}</Button>
          )}
          {c && (savedBenefit(i) || !flagged.includes(i)) && <Button size="sm" variant="ghost" onClick={() => setChoice(i, null)} className="border border-slate-300 text-slate-600 shadow-none">{savedBenefit(i) ? 'Keep the saved one' : "Keep the AI's"}</Button>}
        </div>
      </li>
    );
  };

  return (
    <section id="claim-preparation" className="mb-6 scroll-mt-4 rounded-xl2 border border-slate-900/10 bg-white/80 p-5 shadow-glass backdrop-blur-xl">
      <h2 className="inline-flex items-center gap-2 text-sm font-semibold text-slate-800"><Stethoscope size={15} /> {oneReview ? '2. Claim preparation' : atDocumentStop ? 'Claim preparation findings' : 'Step 2 of 2: check the claim preparation'}</h2>
      <p className="mt-1 text-sm text-slate-600">
        {oneReview
          ? 'What the claim will be when the documents are decided. Nothing has gone to IAS. Change what is wrong, then save the documents and the claim together below.'
          : atDocumentStop
          ? 'What the claim will be when the documents are decided. Nothing has gone to IAS. Save your choices here first, then save the document findings above: the claim is then prepared with your choices and does not stop again for them.'
          : "The documents are done. Check what the AI wasn't sure of below; the revision is prepared with your choices and only then goes to IAS."}
      </p>
      {saved && (
        <p className="mt-2 rounded-lg bg-ulink-teal/10 px-3 py-2 text-sm text-ulink-teal-dark">
          Your saved choices are marked "saved" below (by {saved.by}). Claim preparation uses them. To change one, choose again and save.
        </p>
      )}
      {review.amount && !atDocumentStop && (
        <p className="mt-2 text-sm text-amber-700">
          The voucher amounts do not match the claimed amount, or a voucher is a refund. Correct each voucher amount or the claimed amount on the amount check, or mark the check OK. Then save all and check again.
        </p>
      )}

      <h3 className="mt-4 text-xs font-semibold uppercase tracking-wide text-slate-500">Diagnosis code</h3>
      {!changeDiagnosis ? (
        <p className="mt-1 text-sm text-slate-700">
          {savedDiagnosis
            ? <>{named(savedDiagnosis.diagCode, savedDiagnosis.diagDesc)} <span className="text-slate-500">— saved (AI: {aiCode?.diagCode ?? 'none'})</span></>
            : diagnosis?.chosen && diagnosis.aiPick !== undefined
            ? <>{named((diagnosis.pick as DiagnosisCandidate | null)?.diagCode, (diagnosis.pick as DiagnosisCandidate | null)?.diagDesc)} <span className="text-slate-500">— chosen (AI: {aiCode?.diagCode ?? 'none'})</span></>
            : <>{named(aiCode?.diagCode, aiCode?.diagDesc)}{percent(diagnosis?.confidence)}</>}{' '}
          <Button size="sm" variant="ghost" aria-label="Change the diagnosis code" onClick={() => setChangeDiagnosis(true)} className="border border-ulink-orange bg-white text-ulink-orange-dark shadow-none hover:bg-ulink-orange/10"><Pencil size={14} /> Change</Button>
        </p>
      ) : (
        <>
          <p className="mt-1 text-sm text-slate-600">
            The AI read “{fromNote ? diagnosis?.doctorNote : diagnosis?.text || 'no diagnosis text'}”{fromNote ? ' on the doctor’s note' : ''} and {diagnosis?.defaulted ? 'found no confident match, so it used' : 'picked'}{' '}
            <span className="font-mono">{aiCode?.diagCode ?? 'none'}</span>{aiCode?.diagDesc ? ` (${aiCode.diagDesc}${diagnosis?.defaulted ? ', the default code' : ''})` : ''}{percent(diagnosis?.confidence)}.
          </p>
          <ReasonText text={diagnosis?.reason} label="AI reasoning" />
          <fieldset className="mt-2 space-y-1">
            {codes.map((c) => (
              <label key={c.diagCode} className="flex items-start gap-2 text-sm text-slate-700">
                <input type="radio" name="diagCode" value={c.diagCode} checked={code === c.diagCode} onChange={() => setCode(c.diagCode)} className="mt-1" />
                <span><span className="font-mono">{c.diagCode}</span> {c.diagDesc}{c.diagCode === aiCode?.diagCode ? <span className="text-slate-500"> — the AI's code</span> : null}</span>
              </label>
            ))}
          </fieldset>
          <form className="mt-2 flex gap-2" onSubmit={(e) => { e.preventDefault(); if (text.trim().length >= 3) search.mutate(); }}>
            <input value={text} onChange={(e) => setText(e.target.value)} placeholder="Type a code or words, e.g. K05 or gingivitis" aria-label="ICD-10 code or description" className={`flex-1 ${selectClass}`} />
            <Button type="submit" variant="ghost" disabled={text.trim().length < 3 || search.isPending}>{search.isPending ? 'Searching…' : 'Search by meaning'}</Button>
          </form>
          {typed.length >= 2 && typed === text.trim() && suggest.data && (
            suggest.data.candidates.length ? (
              <ul className="mt-1 max-h-60 overflow-y-auto rounded-lg border border-slate-900/10 bg-white text-sm shadow-sm">
                {suggest.data.candidates.map((c) => (
                  <li key={c.diagCode}>
                    <button type="button" onClick={() => { setPicked(c); setCode(c.diagCode); setText(''); }} className="w-full px-2.5 py-1.5 text-left text-slate-700 hover:bg-slate-50">
                      <span className="font-mono">{c.diagCode}</span> {c.diagDesc}
                    </button>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="mt-1 text-xs text-slate-500">No code or description contains “{typed}”. Try Search by meaning.</p>
            )
          )}
          {suggest.isError && <p className="mt-1 text-sm text-red-600">{(suggest.error as Error).message}</p>}
          {search.isError && <p className="mt-2 text-sm text-red-600">{(search.error as Error).message}</p>}
          {!review.diagnosis && (
            <Button size="sm" variant="ghost" onClick={() => { setCode(''); setChangeDiagnosis(false); }} className="mt-2 border border-slate-300 text-slate-600 shadow-none">Keep the AI's code</Button>
          )}
        </>
      )}

      {lines.length > 0 && (
        <>
          <h3 className="mt-4 text-xs font-semibold uppercase tracking-wide text-slate-500">Benefit per voucher</h3>
          {flagged.length > 0 && <ul className="divide-y divide-slate-900/5">{flagged.map(voucherRow)}</ul>}
          {sure.length > 0 && (
            <>
              <button onClick={() => setShowSure((s) => !s)} aria-expanded={showSure} className="mt-1 text-xs text-ulink-teal-dark hover:underline">
                {showSure ? 'Hide' : 'Show'} {sure.length} voucher{sure.length === 1 ? '' : 's'} the AI was sure of
              </button>
              {showSure && <ul className="divide-y divide-slate-900/5">{sure.map(voucherRow)}</ul>}
            </>
          )}
        </>
      )}

      {lines.length > 0 && (
        <>
          <h3 className="mt-4 text-xs font-semibold uppercase tracking-wide text-slate-500">Manual rejection (vitamins / supplements)</h3>
          {!vitaminCase && rejectionRows.length === 0 && (
            <p className="mt-1 text-xs text-slate-500">The AI found no vitamins or supplements. Add a rejection if a voucher has an item that is not covered.</p>
          )}
          {flaggedRejections.length > 0 && (
            <p className="mt-1 text-xs text-amber-700">The AI was not sure of voucher {flaggedRejections.map((i) => i + 1).join(', ')}: check the bill and set the rejection, or No rejection.</p>
          )}
          <ul className="divide-y divide-slate-900/5">
            {rejectionRows.map((i) => {
              const line = lines[i];
              const r = rejections[i];
              // A saved rejection goes over the AI's (amount null: no rejection on this voucher).
              const kept = savedRejection(i);
              const sent = kept ? (kept.amount == null ? null : { vitamin_exclude_amount: kept.amount, vitamin_remark: kept.remark }) : line.vitamin?.rejection;
              return (
                <li key={i} className="py-2 text-sm">
                  <p className="text-slate-800">
                    <span className="font-medium">Voucher {i + 1}</span>{line.voucherType ? ` · ${line.voucherType}` : ''} · {money(line.subtotal)}
                    {!r && sent && <span className="text-slate-500"> — {kept ? 'saved' : line.vitamin?.chosen ? 'chosen' : 'AI'}: {money(sent.vitamin_exclude_amount)} MMK</span>}
                    {!r && kept && !sent && <span className="text-ulink-teal-dark"> — saved: No rejection</span>}
                  </p>
                  {!r && sent?.vitamin_remark && <p className="mt-0.5 text-xs text-slate-500">{sent.vitamin_remark}</p>}
                  {r && !r.removed && (
                    <div className="mt-2 grid gap-2 sm:grid-cols-[8rem_1fr]">
                      <input
                        inputMode="numeric"
                        value={r.amount}
                        onChange={(e) => setRejection(i, { ...r, amount: e.target.value.replace(/[^0-9.]/g, '') })}
                        placeholder="Amount"
                        aria-label={`Voucher ${i + 1} rejected amount`}
                        className={selectClass}
                      />
                      <input
                        value={r.remark}
                        onChange={(e) => setRejection(i, { ...r, remark: e.target.value })}
                        placeholder="e.g. Vit C - 10,000 MMK is not covered due to supplement."
                        aria-label={`Voucher ${i + 1} remark`}
                        maxLength={500}
                        className={selectClass}
                      />
                    </div>
                  )}
                  {r?.removed && <p className="mt-0.5 text-xs text-slate-500">No rejection on this voucher.</p>}
                  <div className="mt-2 flex flex-wrap gap-2">
                    {(!r || r.removed) && (
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => setRejection(i, { amount: sent?.vitamin_exclude_amount != null ? String(sent.vitamin_exclude_amount) : '', remark: sent?.vitamin_remark ?? '', removed: false })}
                        className="border border-ulink-orange bg-white text-ulink-orange-dark shadow-none hover:bg-ulink-orange/10"
                      >
                        <Pencil size={14} /> Edit
                      </Button>
                    )}
                    {/* Added on a voucher with no rejection: Remove takes the row away; otherwise No rejection is a decision. */}
                    {!r?.removed && (sent || flaggedRejections.includes(i)) && !(kept && !sent) && (
                      <Button size="sm" variant="ghost" onClick={() => setRejection(i, { amount: '', remark: '', removed: true })} className="border border-ulink-orange bg-white text-ulink-orange-dark shadow-none hover:bg-ulink-orange/10">No rejection</Button>
                    )}
                    {r && (kept || !flaggedRejections.includes(i)) && (
                      <Button size="sm" variant="ghost" onClick={() => setRejection(i, null)} className="border border-slate-300 text-slate-600 shadow-none">{kept ? 'Keep the saved one' : sent ? 'Keep as it was' : 'Remove'}</Button>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
          {addable.length > 0 && (
            <select
              value=""
              onChange={(e) => e.target.value && setRejection(Number(e.target.value), { amount: '', remark: '', removed: false })}
              aria-label="Add a rejection to a voucher"
              className={`mt-2 sm:w-64 ${selectClass}`}
            >
              <option value="">+ Add rejection to a voucher</option>
              {addable.map((i) => <option key={i} value={i}>Voucher {i + 1}{lines[i].voucherType ? ` · ${lines[i].voucherType}` : ''} · {money(lines[i].subtotal)}</option>)}
            </select>
          )}
        </>
      )}

      <p className="mb-1 mt-4 text-xs font-medium text-slate-600">Why these? Pick a reason, or write your own</p>
      <QuickReasons
        reasons={['The medical record supports this diagnosis.', 'The voucher shows this benefit.', 'The voucher lists a vitamin or supplement.']}
        value={comment}
        onPick={setComment}
      />
      <label className="block">
        <span className="mb-1 block text-sm font-medium text-slate-700">Reason (required)</span>
        <textarea
          value={comment}
          onChange={(e) => setComment(e.target.value)}
          rows={2}
          placeholder="e.g. The dental slip says chronic gingivitis; the pharmacy bill is outpatient medicine."
          className="w-full rounded-lg border border-slate-900/10 bg-white px-3 py-2 text-sm text-slate-800 outline-none focus:border-ulink-orange focus:ring-2 focus:ring-ulink-orange/20"
        />
      </label>
      <p className="mt-2 text-xs text-slate-500">STP is worked out again with these choices: a benefit change can move the claim in or out of STP.</p>
      {missing.length > 0 && <p className="mt-1 text-xs text-amber-700">Still to choose: {missing.join(', ')}.</p>}
      {save.isError && <p className="mt-2 text-sm text-red-600">{(save.error as Error).message}</p>}
      <div id="preparation-save" className="mt-3">
        {oneReview ? (
          <>
            <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">Document decisions saved with this</p>
            {corrections?.lines.length || newLines.length ? (
              <ul className="mb-2 mt-1 list-disc pl-5 text-sm text-slate-700">
                {(corrections?.lines ?? []).map((line, i) => <li key={i}>{line}</li>)}
                {newLines.map((line) => <li key={`line:${line}`}>New request line: {line}</li>)}
              </ul>
            ) : (
              <p className="mb-2 mt-1 text-sm text-slate-500">None yet.</p>
            )}
            {documentDecisions > 0 && !corrections?.allDecided && (
              <p className="mb-2 text-xs text-amber-700">
                Still to decide above: {(corrections?.openLabels ?? []).map((l) => l.replace(/\.$/, '')).join('; ')}.{' '}
                {corrections?.firstOpenKey && (
                  <button type="button" onClick={() => document.getElementById(`finding-${corrections.firstOpenKey}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' })} className="font-medium underline">
                    Go to the first one
                  </button>
                )}
              </p>
            )}
            {(corrections?.notReady ?? 0) > 0 && <p className="mb-2 text-xs text-amber-700">Finish the decisions above first: each needs a reason.</p>}
            <p className="mb-2 text-xs text-slate-600">
              {documentDecisions
                ? `One save: ${changed ? 'these claim choices and ' : ''}the document decisions. The case is checked again${changed ? ', then the claim is prepared with these choices' : ''}.${sendsRequest ? ' Then the customer gets the request at once.' : ''}`
                : 'No document decision to save with this: only the claim choices are saved, and the case stays here.'}
            </p>
            <Button disabled={oneSaveBlocked || save.isPending} onClick={() => save.mutate()}>
              {save.isPending ? 'Saving…' : sendsRequest ? 'Save and send the request to the customer' : documentDecisions ? 'Save all and check again' : 'Save the claim choices'}
            </Button>
          </>
        ) : fixes.length > 0 ? (
          <>
            <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">Corrections saved with this</p>
            <ul className="mb-2 mt-1 list-disc pl-5 text-sm text-slate-700">
              {(corrections?.lines ?? []).map((line, i) => <li key={i}>{line}</li>)}
            </ul>
            {(corrections?.notReady ?? 0) > 0 && <p className="mb-2 text-xs text-amber-700">Finish the corrections above first: each needs the new value and a reason.</p>}
            <p className="mb-2 text-xs text-slate-600">
              One save: {changed ? 'these choices and ' : ''}the correction{fixes.length === 1 ? '' : 's'}. The case is checked again from the document
              check{changed ? ', then the revision is prepared with these choices' : ' and comes back here'}.
            </p>
            <Button
              disabled={(corrections?.notReady ?? 0) > 0 || (changed && (missing.length > 0 || !!reasonProblem(comment))) || save.isPending}
              onClick={() => save.mutate()}
            >
              {save.isPending ? 'Saving…' : 'Save all and check again'}
            </Button>
          </>
        ) : (
          <Button disabled={missing.length > 0 || !changed || !!reasonProblem(comment) || save.isPending} onClick={() => save.mutate()}>
            {save.isPending ? 'Saving…' : atDocumentStop ? 'Save the claim choices' : 'Save and prepare the revision'}
          </Button>
        )}
      </div>
    </section>
  );
}
