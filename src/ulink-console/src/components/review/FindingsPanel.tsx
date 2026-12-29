import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import clsx from 'clsx';
import * as AlertDialog from '@radix-ui/react-alert-dialog';
import { AlertTriangle, Check, ChevronDown, FileText, Mail, Pencil, Plus, Trash2, Undo2, X } from 'lucide-react';
import { ConfidenceBadge } from '../common/ConfidenceBadge';
import { ReasonText } from '../common/ReasonText';
import { RevisedValue } from '../common/RevisedValue';
import { useConfidenceThreshold } from '../../hooks/useConfidenceThreshold';
import { useDocumentEmailsOn } from '../../hooks/useDocumentEmailsOn';
import type { AppliedCorrection, AssessmentLine, CheckPage, ChecklistItem, CorrectionOption, FieldRead, WrongStep } from '../../types/case';
import { pageRef, type PageRef, type ViewFile } from '../../lib/caseFiles';
import { InlineCorrection } from './InlineCorrection';
import { CONFIRM_QUICK_REASON, CONTRACT_EXCLUSION_ITEM, isBypassItem, askItem, newAskDraft, draftItem, draftLine, draftProblem, newDraft, reasonProblem, type CorrectionDraft, type PendingCorrections } from '../../lib/correctionDraft';
import { createCorrections } from '../../api/casesApi';
import { getAiChecklist, type AiCheck } from '../../api/aiChecklistApi';
import { Button } from '../common/Button';

/** One thing the AI decided or read, as the review workspace lists it. correct: the correction item ("value:…" / "verdict:…"). */
interface Finding {
  key: string;
  /** The check's code (AI checklist catalog), for What to do and the risk; null for a value the AI read. */
  code?: string | null;
  label: string;
  value?: string | number | null;
  passed: boolean | null;
  confidence: number | null;
  why: string | null;
  page: string | null;
  correct: string | null;
  /** The value the AI read (FieldRead field), for its before and after when a person revised it. */
  field?: string;
  /** What "✓ Right" confirms: the item itself — for a voucher both its amount and its date (one evidence covers both). */
  confirms: string[];
  /** A rule check: the values it compared ("value:…"), each offered for ✎ Edit on the check's own line. */
  edits?: string[];
  /** The pages the check looked at, each a link (UAT 17/11). */
  pages?: CheckPage[];
  /** The missing mandatory fields with nothing to edit: a Mark OK each ("verdict:MISSING_MANDATORY_FIELD:<label>"). */
  oks?: string[];
}

// A voucher's evidence ("voucher 2") covers its amount and its date: Right confirms both.
const confirmItemsFor = (field: string) => {
  const voucher = field.match(/^voucher (\d+)$/);
  return voucher ? [`value:invoices.items.${Number(voucher[1]) - 1}.subtotal`, `value:invoices.items.${Number(voucher[1]) - 1}.date`] : [`value:${field}`];
};

// A voucher's evidence ("voucher 2") → its amount, the correction item a person most often needs.
const correctionItemFor = (field: string) => {
  const voucher = field.match(/^voucher (\d+)$/);
  return voucher ? `value:invoices.items.${Number(voucher[1]) - 1}.subtotal` : `value:${field}`;
};

// The pages a check looked at, grouped by what is on them: "Voucher 1 Page#6 · Medical record Page#3, Page#4". Each page
// opens on the left; a page of a file not on this case is shown without a link.
function PageLinks({ pages, files, onOpenPage }: { pages?: CheckPage[]; files: ViewFile[]; onOpenPage: (ref: PageRef) => void }) {
  if (!pages?.length) return null;
  const groups: { what: string; pages: string[] }[] = [];
  for (const p of pages) {
    const last = groups[groups.length - 1];
    if (last?.what === p.what) last.pages.push(p.page);
    else groups.push({ what: p.what, pages: [p.page] });
  }
  return (
    <p className="mt-1 flex flex-wrap items-center gap-x-1 text-xs text-slate-500">
      <FileText size={12} className="shrink-0" />
      {groups.map((g, gi) => (
        <span key={`${g.what}-${gi}`}>
          {gi > 0 && <span className="mx-1 text-slate-300">·</span>}
          {g.what}{' '}
          {g.pages.map((page, pi) => {
            const ref = pageRef(page, files);
            const text = `Page#${page.match(/ - page (\d+)$/)?.[1] ?? '?'}`;
            return (
              <span key={page}>
                {pi > 0 && ', '}
                {ref
                  ? <button onClick={() => onOpenPage(ref)} title={page} className="text-ulink-teal-dark hover:underline">{text}</button>
                  : <span title={`${page} (file not on this case)`}>{text}</span>}
              </span>
            );
          })}
        </span>
      ))}
    </p>
  );
}

/**
 * The findings of a case, built from what the checks stored (no AI): every value the AI read with its evidence
 * (E3b), every checklist line (the mandatory fields as one line), and the member / claim decisions read-only.
 * A checklist line takes the page of the least sure value it used.
 */
function buildFindings(checklist: ChecklistItem[], options: CorrectionOption[]): Finding[] {
  const canCorrect = (item: string) => (options.some((o) => `${o.kind}:${o.item}` === item) ? item : null);
  const read: FieldRead[] = checklist.find((c) => c.code === 'FIELDS_READ')?.fields ?? [];
  const pageOf = (fields?: string[]) => read.find((f) => fields?.includes(f.field) && f.page)?.page ?? null;

  const values: Finding[] = read.map((f) => ({
    key: `value-${f.field}`, field: f.field, label: f.label, value: f.value, passed: true, confidence: f.confidence,
    why: f.reportedBy ? `${f.reason ?? ''} (reported on its check)`.trim() : f.reason, page: f.page, correct: canCorrect(correctionItemFor(f.field)),
    confirms: confirmItemsFor(f.field).filter((item) => canCorrect(item)),
  }));
  const mandatory = checklist.filter((c) => c.code === 'MISSING_MANDATORY_FIELD');
  const missing = mandatory.filter((c) => c.passed === false).map((c) => c.label);
  // Benefit type and documents found: information only, so never "unsure" (the AI's confidence is in the text, not on the
  // row); one row per page, opening that page.
  const benefit = checklist.find((c) => c.code === 'BENEFIT_TYPE');
  const benefitValue = benefit?.benefitType
    ? `${benefit.benefitType.code} ${benefit.benefitType.desc}${benefit.benefitType.treatment ? ` (${benefit.benefitType.treatment})` : ''}`
    : null;
  const info: Finding[] = benefit
    ? [{ key: 'benefit-type', label: 'Benefit type', value: benefitValue, passed: true, confidence: null, why: benefit.note ?? null, page: null, correct: null, confirms: [] }]
    : [];
  // Medical documents dated: a rule, not the AI's score — an undated document is an open finding (no "AI 0%" badge).
  const dates = checklist.find((c) => c.code === 'DOCUMENT_DATES');
  const datesRow: Finding[] = dates
    // Mark OK (UAT 17/11): e.g. page 3 is the medical book cover, so it has no date.
    ? [{ key: 'document-dates', code: 'DOCUMENT_DATES', label: dates.label, passed: (dates.confidence ?? null) === 0 ? false : true, confidence: null, why: dates.note ?? null, pages: dates.pages, page: null, correct: canCorrect('verdict:DOCUMENT_DATES'), confirms: [] }]
    : [];
  // The customer's new documents differ from the claim (after a reply): keep the claim (Mark OK), revise the value, or
  // remove the new voucher.
  const reply = checklist.find((c) => c.code === 'REPLY_DIFFERENCES');
  const replyRow: Finding[] = reply
    ? [{
      key: 'reply-differences', code: 'REPLY_DIFFERENCES', label: reply.label, passed: (reply.confidence ?? null) !== 0, confidence: null, why: reply.note ?? null, pages: reply.pages, page: null,
      correct: canCorrect('verdict:REPLY_DIFFERENCES'), confirms: [], edits: (reply.editItems ?? []).map((item) => `value:${item}`).filter((item) => canCorrect(item)),
    }]
    : [];
  const documents: Finding[] = (checklist.find((c) => c.code === 'DOCUMENT_LIST')?.documents ?? []).map((d, i) => ({
    key: `document-${i}`, label: `Document: ${d.label}`, value: d.date, passed: true, confidence: null,
    why: [d.date ? null : d.dateRead ? `Date unclear: "${d.dateRead}"` : 'No date on this page', d.confidence != null ? `AI ${Math.round(d.confidence * 100)}%` : null, d.reason]
      .filter(Boolean).join(' — '),
    page: d.page, correct: null, confirms: [],
  }));
  const checks: Finding[] = checklist
    .filter((c) => !['FIELDS_READ', 'MISSING_MANDATORY_FIELD', 'DOCUMENT_LIST', 'BENEFIT_TYPE', 'DOCUMENT_DATES', 'REPLY_DIFFERENCES'].includes(c.code ?? ''))
    .map((c) => {
      const edits = (c.editItems ?? []).map((item) => `value:${item}`).filter((item) => canCorrect(item));
      return {
        key: `check-${c.code}`, code: c.code ?? null, label: c.label, passed: c.passed, confidence: c.confidence ?? null,
        // The check's own pages when it has them; else the page of the least sure value it used.
        why: c.note ?? c.reason ?? null, pages: c.pages, page: c.pages?.length ? null : pageOf(c.usedFields), correct: canCorrect(`verdict:${c.code}`),
        // A check with no verdict of its own (the values check): "✓ Right" confirms the values it named, as read.
        confirms: canCorrect(`verdict:${c.code}`) ? [`verdict:${c.code}`] : edits,
        edits,
      };
    });
  if (mandatory.length) {
    checks.push({
      key: 'check-mandatory', code: 'MISSING_MANDATORY_FIELD', label: 'Mandatory fields', passed: missing.length === 0, confidence: null,
      why: missing.length ? `Not found: ${missing.join('; ')}` : `All ${mandatory.length} found.`, page: null, correct: null, confirms: [],
      // A missing field a person can correct (an "unclear" reading the document shows elsewhere): ✎ Edit on this row.
      edits: mandatory.filter((c) => c.passed === false).flatMap((c) => c.editItems ?? []).map((item) => `value:${item}`).filter((item) => canCorrect(item)),
      // A missing field with nothing to edit (e.g. the form has no email box): Mark OK on it (UAT 17/11).
      oks: mandatory.filter((c) => c.passed === false && !c.editItems?.length).map((c) => `verdict:MISSING_MANDATORY_FIELD:${c.label}`).filter((item) => canCorrect(item)),
    });
  }
  return [...values, ...replyRow, ...checks, ...datesRow, ...info, ...documents];
}

/**
 * Right side of the review workspace (SYSTEM_4 E4-20): unsure first (at or below the AI confidence threshold), then
 * failed, then passed (collapsed). Each finding: confidence, why, and the page it came from (opens on the left);
 * Correct opens the correction form with that item chosen. Member and claim decisions are shown read-only.
 */
export function FindingsPanel({
  checklist,
  lines,
  options,
  files,
  onOpenPage,
  caseId,
  canCorrect,
  onConfirm,
  confirming = false,
  confirmed,
  applied,
  documentsOverridden = false,
  onPendingChange,
  onRequestLinesChange,
  saveBelow = false,
  claimBelow = false,
  onSaved,
  status = '',
  requestsAllowed = false,
  openRequestLines = [],
}: {
  /** The case status: where every finding needs a decision, and where Ask the customer is offered (SYSTEM_5 review actions 4.8, 4.9). */
  status?: string;
  /** The reviewer's own request lines can be added now (case-requests REQUEST_FROM), and the open ones. */
  requestsAllowed?: boolean;
  openRequestLines?: string[];
  /** After a save: what happened, for the page to show. */
  onSaved?: (message: string) => void;
  /** The open changes, each time they change — for a save elsewhere on the page (the claim preparation stop). */
  onPendingChange?: (pending: PendingCorrections) => void;
  /** The new request lines not saved yet, each time they change — for the email draft on the page. */
  onRequestLinesChange?: (lines: string[]) => void;
  /** The changes are saved with the claim preparation below, in one save: no save button here. */
  saveBelow?: boolean;
  /** The claim preparation panel below is part of this review (the document stop, UAT 17/11): its save sends the new
   * request lines too (the lines box stays here), and the vitamins are decided there (their row is information here). */
  claimBelow?: boolean;
  /** Mark OK on an unsure value: the reviewer checked it against the document (SYSTEM_4 E5b), with a reason; null when they can't. */
  onConfirm: ((items: string[], reason: string) => Promise<boolean>) | null;
  /** A confirmation is being saved — the buttons wait (no double count). */
  confirming?: boolean;
  /** Items ("value:…" / "verdict:…") this reviewer already confirmed, with the value they confirmed. */
  confirmed: Map<string, unknown>;
  /** The value corrections in force on the case: each value shows what the AI read and what it was revised to. */
  applied: AppliedCorrection[];
  checklist: ChecklistItem[];
  /** A person overrode the document check: its failed / unsure findings are handled, not open. */
  documentsOverridden?: boolean;
  lines: AssessmentLine[];
  options: CorrectionOption[];
  files: ViewFile[];
  onOpenPage: (ref: PageRef) => void;
  caseId: string;
  /** Corrections allowed now and by this person: each finding offers Edit / Mark OK / Mark wrong in place. */
  canCorrect: boolean;
}) {
  const threshold = useConfidenceThreshold();
  const emailsOn = useDocumentEmailsOn();
  // The value / verdict a "✓ Right" would confirm now (as the API's option.current); items read as nothing are skipped.
  const currentOf = (item: string) => options.find((o) => `${o.kind}:${o.item}` === item)?.current ?? null;
  // No medical record date, but a photo shows the visit date: Mark OK says that the page is not the medical record.
  const toConfirm = (f: Finding) => f.confirms.filter((item) => currentOf(item) != null || (f.field === 'medical_record.date' && f.confidence === 0));
  const isConfirmed = (f: Finding) => toConfirm(f).length > 0 && toConfirm(f).every((item) => confirmed.has(item) && confirmed.get(item) === currentOf(item));
  const [showPassed, setShowPassed] = useState(false);
  // Checks that had nothing to compare: nothing to do, so folded like the passed ones.
  // Changes not saved yet, by where they were opened ("finding key", "finding key|item" or the option item): several at
  // once, saved together with "Save all and check again" (owner, 2026-10-20 — not one finding per pipeline run).
  const [drafts, setDrafts] = useState<Record<string, CorrectionDraft>>({});
  const openDraft = (key: string, option: CorrectionOption, passed?: boolean, wrongStep?: WrongStep) => setDrafts((d) => ({ ...d, [key]: newDraft(option, passed, wrongStep) }));
  const closeDraft = (key: string) => {
    setDrafts(({ [key]: _closed, ...rest }) => rest);
    setDone(({ [key]: _done, ...rest }) => rest);
  };
  // Decision cards the reviewer folded with Done (SYSTEM_5 review actions): one line with Change and Undo.
  const [done, setDone] = useState<Record<string, boolean>>({});
  // Mark OK on an unsure value: saved at once (learning data), so its reason box lives here, not in a draft.
  const [confirmReason, setConfirmReason] = useState<Record<string, string>>({});
  const [reviewOpen, setReviewOpen] = useState(false);
  // What it checks, what you can do and the risk if you mark it OK (AI checklist catalog). Super admin only, like the
  // corrections: without it the findings still show, with no What to do line.
  const { data: checklistCatalog } = useQuery({ queryKey: ['ai-checklist'], queryFn: getAiChecklist, enabled: canCorrect, staleTime: 5 * 60_000 });
  const checkOf = (code?: string | null): AiCheck | undefined => (code ? checklistCatalog?.checks.find((c) => c.code === code || c.item === code) : undefined);
  // One draft per value or check: a value offered in two places (a finding and a rule check's ✎ Edit) opens once.
  const hasDraft = (option: CorrectionOption) => Object.values(drafts).some((d) => d.option.kind === option.kind && d.option.item === option.item);
  const draftForm = (key: string, risk?: string | null, customerText?: string | null) => drafts[key] && (
    <InlineCorrection
      draft={drafts[key]}
      revised={applied.find((c) => c.item === drafts[key].option.item)}
      onChange={(draft) => setDrafts((d) => ({ ...d, [key]: draft }))}
      onUndo={() => closeDraft(key)}
      risk={risk}
      customerText={customerText}
      done={!!done[key]}
      onDone={(isDone) => setDone((d) => ({ ...d, [key]: isDone }))}
    />
  );
  const pending = Object.values(drafts);
  const notReady = pending.filter((d) => draftProblem(d)).length;
  // The reviewer's own new request lines (4.10), saved with the decisions.
  const [newLines, setNewLines] = useState<string[]>([]);
  useEffect(() => { onRequestLinesChange?.(newLines); }, [newLines, onRequestLinesChange]);
  const [lineText, setLineText] = useState('');
  const corrections = pending.filter((d) => !d.ask);
  const asks = pending.filter((d) => d.ask);
  const queryClient = useQueryClient();
  const saveAll = useMutation({
    mutationFn: () => createCorrections(caseId, corrections.map(draftItem), asks.map(askItem), newLines),
    onSuccess: () => {
      setDrafts({});
      setDone({});
      setNewLines([]);
      setReviewOpen(false);
      onSaved?.('Saved. The case is being checked again. You can follow it on the Reviewed page.');
      for (const key of ['case', 'cases', 'review-queue', 'reviewed', 'cases-overview', 'approvals', 'email-draft']) queryClient.invalidateQueries({ queryKey: [key] });
    },
  });
  // Corrections no longer allowed (the case moved, someone else decided it): open changes can't be saved.
  useEffect(() => {
    if (!canCorrect) {
      setDrafts({});
      setNewLines([]);
    }
  }, [canCorrect]);
  // Unsaved changes: the browser asks before the tab is closed or reloaded.
  useEffect(() => {
    if (!pending.length && !newLines.length) return undefined;
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [pending.length, newLines.length]);
  const optionOf = (item: string | null) => (item ? options.find((o) => `${o.kind}:${o.item}` === item) ?? null : null);
  const findings = buildFindings(checklist, options);
  // Not checked (nothing to compare, or turned off): not shown here — nothing to decide (owner, 2026-10-29). Turned-off
  // checks still read "Turned off" in the case page assessment. Kept out of Passed.
  const notChecked = findings.filter((f) => f.passed === null);
  const isUnsure = (f: Finding) => f.passed === true && f.confidence != null && f.confidence <= threshold;
  // Decided in the claim panel below (UAT 17/11): the vitamins found are its manual rejection. Information here, not
  // counted. Only found (failed): a pass, or the AI unsure, has no rejection there (as nextAction.js decidedInClaim).
  const decidedBelow = (f: Finding) => claimBelow && f.code === 'VITAMIN_OR_SUPPLEMENT' && f.passed === false;
  const below = findings.filter(decidedBelow);
  const open = findings.filter((f) => (f.passed === false || isUnsure(f)) && !decidedBelow(f));
  const unsure = documentsOverridden ? [] : open.filter(isUnsure);
  const failed = documentsOverridden ? [] : open.filter((f) => f.passed === false);
  const handled = documentsOverridden ? open : [];
  const passed = findings.filter((f) => !open.includes(f) && !notChecked.includes(f) && !below.includes(f));
  const decisions = lines.filter((l) => l.area === 'member' || l.area === 'claim');
  // Values claim preparation reads that are picked from a list (voucher type, type of patient): shown so a wrong one can
  // be corrected before the claim goes to IAS.
  const choiceValues = options.filter((o) => o.type === 'choice');
  // Open member findings, each marked OK on its own (not coverage: the whole-check override covers that).
  const memberFindings = options.filter((o) => o.kind === 'verdict' && o.item.startsWith('member:'));

  // What to do (SYSTEM_5 review actions 4.0): from the catalog for a check; for a value the AI was unsure of, the same
  // plain advice every time.
  const whatToDo = (f: Finding) => {
    const check = checkOf(f.code);
    if (check) return { does: check.does, can: check.reviewerCan.join('. '), risk: check.riskIfOk };
    if (f.code == null && isUnsure(f)) {
      return {
        does: 'The AI was not sure it read this value right.',
        can: 'Open the page. If the value is right, Mark OK. If it is wrong, Revise it.',
        risk: 'A misread value may go to IAS, or a check may use the wrong value.',
      };
    }
    return null;
  };
  // Decided: a complete draft (reason long enough) or a Mark OK already saved — an empty card is not a decision.
  // A voucher removed in a draft decides every finding that compared it (as the API's undecided rule, UAT 17/11).
  const removedNow = new Set(Object.values(drafts).filter((d) => d.option.type === 'remove' && !draftProblem(d)).map((d) => d.option.item.split('.')[2]));
  const comparesRemoved = (f: Finding) => (f.edits ?? []).some((item) => removedNow.has(item.match(/^value:invoices\.items\.(\d+)\./)?.[1] ?? ''));
  const readyAt = (key: string) => Boolean(drafts[key]) && !draftProblem(drafts[key]);
  // The mandatory fields: every missing one decided (an Edit or its Mark OK), as the API's undecided rule.
  const hasDecision = (f: Finding) => (f.code === 'MISSING_MANDATORY_FIELD'
    ? readyAt(`${f.key}|ask`) || [...(f.edits ?? []), ...(f.oks ?? [])].every((item) => readyAt(`${f.key}|${item}`))
    : Object.entries(drafts).some(([k, d]) => (k === f.key || k.startsWith(`${f.key}|`)) && !draftProblem(d)) || isConfirmed(f) || comparesRemoved(f));
  // The vouchers a finding compared, to remove: one that is not part of the claim (its amount compared).
  const removesOf = (f: Finding) => (f.edits ?? []).map((item) => item.match(/^value:invoices\.items\.(\d+)\.subtotal$/)?.[1])
    .filter((n): n is string => n != null).map((n) => optionOf(`value:invoices.items.${n}.remove`)).filter((o): o is CorrectionOption => o != null);
  // Vouchers removed by a person, to put back.
  const restores = options.filter((o) => o.type === 'restore');
  // A balance finding only on vouchers removed in a draft goes with them (as the API's undecided rule).
  const memberDecided = (o: CorrectionOption) => (!!drafts[o.item] && !draftProblem(drafts[o.item]))
    || Boolean(o.coverKeys?.length && o.coverKeys.every((k) => removedNow.has(String(Number(k.split('|')[0]) - 1))));

  // A failed or unsure finding (SYSTEM_5 review actions 4.1): a card with "Needs your decision", What to do, and clear
  // buttons — Mark OK and Revise first.
  // Ask the customer (4.9): where the documents are missing and wait for a person, on a failed document finding.
  const canAskHere = canCorrect && /DOCUMENTS_REVIEW$/.test(status);
  // Every open finding decided before the save (4.8), at the member and document review stops.
  const decideAll = canCorrect && /(MEMBER_REVIEW_REQUIRED|DOCUMENTS_REVIEW|DOCUMENTS_UNSURE)$/.test(status);
  const askKey = (f: Finding) => `${f.key}|ask`;
  // The save is the release (owner, 2026-12-15): every failed item asked of the customer or marked OK, so the check run
  // after the save sends the request with the asked items only, with no second hold (corrections.js askCovers).
  const markedOkNow = (f: Finding) => Object.entries(drafts).some(([k, d]) => (k === f.key || k.startsWith(`${f.key}|`))
    && !d.ask && d.option.kind === 'verdict' && d.passed === true && !draftProblem(d));

  // What the reviewer can do on one open finding (4.1). Nothing possible: "No action here", never a blocker (4.8.3).
  const actionsOf = (f: Finding) => {
    const option = optionOf(f.correct);
    const asking = !!drafts[askKey(f)];
    const confirmItems = toConfirm(f);
    const confirmOpen = confirmReason[f.key] != null;
    const canMarkOk = canCorrect && !asking && option?.kind === 'verdict' && option.current === false && !hasDraft(option);
    // Mark OK on an unsure value (saved at once) — never on a failed check, whose Mark OK is the draft above.
    const canConfirm = isUnsure(f) && !(option?.kind === 'verdict' && option.current === false) && !(option && hasDraft(option))
      && !!onConfirm && confirmItems.length > 0 && !isConfirmed(f) && !confirmOpen;
    const revise = canCorrect && !asking ? [
      ...(option?.kind === 'value' && !hasDraft(option) ? [{ key: f.key, o: option, label: 'Revise' }] : []),
      ...(f.edits ?? []).map((item) => optionOf(item)!).filter((o) => !hasDraft(o)).map((o) => ({
        key: `${f.key}|${o.kind}:${o.item}`, o,
        label: `Revise ${o.label}${o.current != null ? ` (${typeof o.current === 'number' ? o.current.toLocaleString('en-US') : String(o.current)})` : ''}`,
      })),
      ...removesOf(f).filter((o) => !hasDraft(o)).map((o) => ({ key: `${f.key}|${o.kind}:${o.item}`, o, label: o.label })),
    ] : [];
    const canMarkWrong = canCorrect && !asking && option?.kind === 'verdict' && option.current === true && !!option.canFail && !hasDraft(option);
    // The verdict when the check offers one, else the finding's own code (the mandatory fields line).
    // Not the reviewer's own open lines (PERSON_REQUEST): those are already a request (the lines box below).
    // Not the undated documents or the reply differences: the API's line passes (it holds as unsure), so the customer is not asked from it.
    const askOption: CorrectionOption | null = canAskHere && f.passed === false && f.code && !['PERSON_REQUEST', 'DOCUMENT_DATES', 'REPLY_DIFFERENCES'].includes(f.code)
      ? (option?.kind === 'verdict' ? option : { kind: 'verdict', item: f.code, label: f.label, type: 'verdict', current: false })
      : null;
    const othersOpen = Object.keys(drafts).some((k) => k !== askKey(f) && (k === f.key || k.startsWith(`${f.key}|`)));
    const canAsk = !!askOption && !asking && !othersOpen;
    const any = canMarkOk || canConfirm || revise.length > 0 || canMarkWrong || canAsk || asking || othersOpen || confirmOpen;
    return { option, confirmItems, confirmOpen, canMarkOk, canConfirm, revise, canMarkWrong, askOption, canAsk, any };
  };

  const openRow = (f: Finding) => {
    const ref = pageRef(f.page, files);
    const guide = whatToDo(f);
    const decided = hasDecision(f);
    const { option, confirmItems, confirmOpen, canMarkOk, canConfirm, revise, canMarkWrong, askOption, canAsk, any } = actionsOf(f);
    const noAction = canCorrect && !decided && !any;
    return (
      <li key={f.key} id={`finding-${f.key}`} className={clsx('my-2 scroll-mt-4 rounded-lg border-l-4 bg-white/80 p-3 text-sm shadow-glass', decided ? 'border-ulink-teal' : noAction ? 'border-slate-300' : f.passed === false ? 'border-red-500' : 'border-amber-500')}>
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          {canCorrect && (decided
            ? <span className="rounded-full bg-ulink-teal/10 px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wide text-ulink-teal-dark">Decided</span>
            : noAction
              ? <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wide text-slate-600" title="Nothing to decide on this page: the customer or the override handles it.">No action here</span>
              : <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wide text-amber-800"><AlertTriangle size={12} /> Needs your decision</span>)}
          <span className="font-medium text-slate-800">{f.label}</span>
          {f.value != null && <span className="text-slate-700">"{f.value}"</span>}
          {f.confidence != null && <ConfidenceBadge confidence={f.confidence} failed={f.passed === false} />}
        </div>
        {/* A check that is still open after a revise: the values it compared, before and after. */}
        {(f.field ? [f.field] : (f.edits ?? []).map((item) => item.replace(/^value:/, ''))).map((field) => <RevisedValue key={field} corrections={applied} field={field} />)}
        <ReasonText text={f.why} />
        <PageLinks pages={f.pages} files={files} onOpenPage={onOpenPage} />
        {guide && (
          <details className="mt-1 text-xs text-slate-600">
            <summary className="cursor-pointer font-medium text-ulink-teal-dark">What to do</summary>
            <dl className="mt-1 space-y-1 pl-3">
              <div><dt className="inline font-semibold">What it checks: </dt><dd className="inline">{guide.does}</dd></div>
              {guide.can && <div><dt className="inline font-semibold">What you can do: </dt><dd className="inline">{guide.can}</dd></div>}
              {guide.risk && <div><dt className="inline font-semibold">Risk if you mark it OK: </dt><dd className="inline">{guide.risk}</dd></div>}
            </dl>
          </details>
        )}
        <div className="mt-2 flex flex-wrap gap-2">
          {canMarkOk && (
            <Button size="sm" aria-label={`Mark OK: ${f.label}`} onClick={() => openDraft(f.key, option!, true)} className="border border-ulink-teal bg-white text-ulink-teal-dark shadow-none hover:bg-ulink-teal/10">
              <Check size={14} /> Mark OK
            </Button>
          )}
          {canCorrect && (f.oks ?? []).map((item) => optionOf(item)!).filter((o) => o && !hasDraft(o)).map((o) => (
            <Button key={o.item} size="sm" aria-label={`Mark OK: ${o.label}`} onClick={() => openDraft(`${f.key}|${o.kind}:${o.item}`, o, true)} className="border border-ulink-teal bg-white text-ulink-teal-dark shadow-none hover:bg-ulink-teal/10">
              <Check size={14} /> Mark OK: {o.label.replace(/^Mandatory field .*?: /, '')}
            </Button>
          ))}
          {canConfirm && (
            <Button size="sm" aria-label={`Mark OK: ${f.label}`} disabled={confirming} onClick={() => setConfirmReason((r) => ({ ...r, [f.key]: CONFIRM_QUICK_REASON }))} className="border border-ulink-teal bg-white text-ulink-teal-dark shadow-none hover:bg-ulink-teal/10">
              <Check size={14} /> Mark OK
            </Button>
          )}
          {isConfirmed(f) && <span className="inline-flex items-center gap-1 text-ulink-teal-dark"><Check size={14} /> Marked OK by you</span>}
          {revise.map(({ key, o, label }) => (
            <Button key={key} size="sm" aria-label={`${label}: ${f.label}`} onClick={() => openDraft(key, o)} className="border border-ulink-orange bg-white text-ulink-orange-dark shadow-none hover:bg-ulink-orange/10">
              {o.type === 'remove' ? <Trash2 size={14} /> : <Pencil size={14} />} {label}
            </Button>
          ))}
          {canMarkWrong && (
            <Button size="sm" variant="ghost" aria-label={`Mark wrong: ${f.label}`} onClick={() => openDraft(f.key, option!, false)} className="border border-red-300 text-red-700 shadow-none">
              <X size={14} /> Mark wrong
            </Button>
          )}
          {canAsk && (
            <Button size="sm" variant="ghost" aria-label={`Ask the customer: ${f.label}`} onClick={() => setDrafts((d) => ({ ...d, [askKey(f)]: newAskDraft(askOption!) }))} className="border border-slate-400 text-slate-700 shadow-none">
              <Mail size={14} /> Ask the customer
            </Button>
          )}
          {ref ? (
            <Button size="sm" variant="ghost" onClick={() => onOpenPage(ref)} className="shadow-none"><FileText size={14} /> View {f.page}</Button>
          ) : (
            f.page && <span className="self-center text-xs text-slate-400">{f.page} (file not on this case)</span>
          )}
        </div>
        {confirmOpen && (
          <div className="mt-2 rounded-lg border border-ulink-teal/40 bg-ulink-teal/5 p-3">
            <p className="mb-2 text-sm font-semibold text-slate-800">Mark OK: {f.label}</p>
            {guide?.risk && <p className="mb-2 text-xs text-amber-800"><span className="font-semibold">Risk if you mark it OK:</span> {guide.risk}</p>}
            <label className="block">
              <span className="mb-1 block text-xs font-medium text-slate-600">Reason (required)</span>
              <textarea
                value={confirmReason[f.key]}
                onChange={(e) => setConfirmReason((r) => ({ ...r, [f.key]: e.target.value }))}
                rows={2}
                className="w-full rounded-lg border border-slate-900/10 bg-white px-2.5 py-1.5 text-sm text-slate-800 outline-none focus:border-ulink-orange focus:ring-2 focus:ring-ulink-orange/20"
              />
            </label>
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <Button
                size="sm"
                disabled={confirming || !!reasonProblem(confirmReason[f.key])}
                onClick={async () => {
                  // Kept until the save worked: on an error the reviewer's reason is still there.
                  if (await onConfirm!(confirmItems, confirmReason[f.key].trim())) setConfirmReason(({ [f.key]: _sent, ...rest }) => rest);
                }}
              >
                <Check size={14} /> Mark OK
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setConfirmReason(({ [f.key]: _closed, ...rest }) => rest)}>Cancel</Button>
              <span className="text-xs text-slate-500">{reasonProblem(confirmReason[f.key]) ?? 'Saved at once. It does not move the case by itself.'}</span>
            </div>
          </div>
        )}
        {draftForm(f.key, guide?.risk)}
        {draftForm(askKey(f), null, checkOf(f.code)?.ifFails ?? null)}
        {(f.edits ?? []).map((item) => <div key={item}>{draftForm(`${f.key}|${item}`)}</div>)}
        {removesOf(f).map((o) => <div key={o.item}>{draftForm(`${f.key}|${o.kind}:${o.item}`)}</div>)}
        {(f.oks ?? []).map((item) => <div key={item}>{draftForm(`${f.key}|${item}`)}</div>)}
      </li>
    );
  };

  const row = (f: Finding) => {
    if (open.includes(f) && !documentsOverridden) return openRow(f);
    const ref = pageRef(f.page, files);
    return (
      <li key={f.key} className="py-2 text-sm">
        <div className="flex flex-wrap items-baseline gap-x-2">
          <span className="font-medium text-slate-800">{f.label}</span>
          {f.value != null && <span className="text-slate-700">"{f.value}"</span>}
          {f.confidence != null && <ConfidenceBadge confidence={f.confidence} failed={f.passed === false} />}
        </div>
        {f.field && <RevisedValue corrections={applied} field={f.field} />}
        <ReasonText text={f.why} plain />
        <PageLinks pages={f.pages} files={files} onOpenPage={onOpenPage} />
        <div className="mt-1 flex flex-wrap gap-3 text-xs">
          {ref ? (
            <button onClick={() => onOpenPage(ref)} className="inline-flex items-center gap-1 text-ulink-teal-dark hover:underline">
              <FileText size={12} /> {f.page}
            </button>
          ) : (
            f.page && <span className="text-slate-400">{f.page} (file not on this case)</span>
          )}
          {decidedBelow(f) && (
            <button onClick={() => document.getElementById('claim-preparation')?.scrollIntoView({ behavior: 'smooth', block: 'start' })} className="font-medium text-ulink-orange-dark hover:underline">
              Decide the rejection in claim preparation below
            </button>
          )}
          {/* A passed line needs no Mark OK: every Mark OK is on an open finding, with a reason (SYSTEM_5 review actions). */}
          {isConfirmed(f) && <span className="text-ulink-teal-dark">✓ Marked OK by you</span>}
          {canCorrect && optionOf(f.correct) && !hasDraft(optionOf(f.correct)!) && (() => {
            const option = optionOf(f.correct)!;
            const action = (label: string, passed?: boolean) => (
              <button onClick={() => openDraft(f.key, option, passed)} className="text-ulink-orange-dark hover:underline">{label}</button>
            );
            if (option.kind === 'value') return action('✎ Edit');
            if (option.current === false) return action('Mark OK', true);
            return option.canFail ? action('Mark wrong', false) : null;
          })()}
        </div>
        {/* A failed or unsure rule check: fix the value it compared, right here (usually better than Mark OK — the
            corrected value is what goes to IAS). */}
        {canCorrect && f.edits?.length && open.includes(f) ? (
          <div className="mt-1 flex flex-wrap gap-x-3 text-xs">
            {f.edits.filter((item) => !hasDraft(optionOf(item)!)).map((item) => {
              const o = optionOf(item)!;
              return (
                <button key={item} onClick={() => openDraft(`${f.key}|${item}`, o)} className="text-ulink-orange-dark hover:underline">
                  ✎ Edit {o.label}{o.current != null ? ` (${typeof o.current === 'number' ? o.current.toLocaleString('en-US') : String(o.current)})` : ''}
                </button>
              );
            })}
          </div>
        ) : null}
        {draftForm(f.key)}
        {(f.edits ?? []).map((item) => <div key={item}>{draftForm(`${f.key}|${item}`)}</div>)}
        {removesOf(f).map((o) => <div key={o.item}>{draftForm(`${f.key}|${o.kind}:${o.item}`)}</div>)}
        {(f.oks ?? []).map((item) => <div key={item}>{draftForm(`${f.key}|${item}`)}</div>)}
      </li>
    );
  };
  // Findings with no possible action are not counted: they never block the save (4.8.3).
  // At the member stop only the member findings: the document findings there are from an earlier check, not decided now.
  const memberStop = /MEMBER_REVIEW_REQUIRED$/.test(status);
  const toDecide = memberStop ? [] : [...unsure, ...failed].filter((f) => hasDecision(f) || actionsOf(f).any);
  const needDecision = toDecide.length + memberFindings.length;
  const decidedCount = toDecide.filter(hasDecision).length + memberFindings.filter(memberDecided).length;
  const firstOpen = toDecide.find((f) => !hasDecision(f));
  const allDecided = !decideAll || decidedCount >= needDecision;
  const changes = pending.length + newLines.length;
  // As the API's askCovers and requestsReleased: the asked findings go out when they are all that is left (vitamins decided
  // in the claim panel still count as left), new request lines alone when every failed finding is marked OK. The lines already
  // asked are not a finding to decide. A check marked wrong here fails and is not asked: the case waits again.
  const sendsRequest = canCorrect && /DOCUMENTS_(REVIEW|UNSURE)$/.test(status) && failed.every((f) => f.code === 'PERSON_REQUEST' || readyAt(askKey(f)) || markedOkNow(f))
    && !pending.some((d) => !d.ask && d.option.kind === 'verdict' && d.passed === false)
    && (asks.length > 0 ? below.length === 0 : newLines.length > 0);
  // The decisions not saved yet, for a save below (the claim panel): after allDecided, which it passes up.
  useEffect(() => {
    onPendingChange?.({
      items: corrections.map(draftItem), notReady, lines: pending.map(draftLine), asks: asks.map(askItem), allDecided,
      openLabels: [...toDecide.filter((f) => !hasDecision(f)).map((f) => f.label), ...memberFindings.filter((o) => !memberDecided(o)).map((o) => o.label)],
      firstOpenKey: firstOpen?.key ?? null, sendsRequest,
    });
    // pending, notReady and allDecided are derived from drafts (and the case).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [drafts, allDecided, sendsRequest, onPendingChange]);
  const section = (title: string, items: Finding[], tone: string) =>
    items.length > 0 && (
      <section className="mb-4">
        <h3 className={clsx('mb-1 text-xs font-semibold uppercase tracking-wide', tone)}>{title} · {items.length}</h3>
        <ul className="divide-y divide-slate-900/5">{items.map(row)}</ul>
      </section>
    );

  return (
    <div>
      {findings.length === 0 && <p className="text-sm text-slate-500">The documents haven't been checked yet.</p>}
      {findings.length > 0 && !canCorrect && <p className="mb-3 text-xs text-slate-500">Corrections are closed at this step.</p>}
      {canCorrect && needDecision > 0 && (
        <p className={clsx('mb-3 rounded-lg px-3 py-2 text-sm font-medium', decidedCount >= needDecision ? 'bg-ulink-teal/10 text-ulink-teal-dark' : 'bg-amber-50 text-amber-800')}>
          {needDecision} finding{needDecision === 1 ? '' : 's'} need{needDecision === 1 ? 's' : ''} your decision · {decidedCount} decided
        </p>
      )}
      {section('Unsure', unsure, 'text-amber-700')}
      {section('Failed', failed, 'text-red-700')}
      {section('Decided in claim preparation below', below, 'text-slate-600')}
      {section('Handled by a person (override)', handled, 'text-slate-500')}
      {passed.length > 0 && (
        <section className="mb-4">
          <button onClick={() => setShowPassed((s) => !s)} aria-expanded={showPassed} className="mb-1 inline-flex items-center gap-1 text-xs font-semibold uppercase tracking-wide text-ulink-teal-dark">
            <ChevronDown size={14} className={clsx(showPassed && 'rotate-180')} /> Passed · {passed.length}
          </button>
          {showPassed && <ul className="divide-y divide-slate-900/5">{passed.map(row)}</ul>}
        </section>
      )}
      {memberFindings.length > 0 && (
        <section className="mb-4">
          <h3 className="mb-1 text-xs font-semibold uppercase tracking-wide text-red-700">Member findings · {memberFindings.length}</h3>
          <ul className="divide-y divide-slate-900/5">
            {memberFindings.map((o) => {
              const check = checkOf(o.item);
              const okButton = 'border border-ulink-teal bg-white text-ulink-teal-dark shadow-none hover:bg-ulink-teal/10';
              return (
                <li key={o.item} className={clsx('my-2 rounded-lg border-l-4 bg-white/80 p-3 text-sm shadow-glass', memberDecided(o) ? 'border-ulink-teal' : 'border-red-500')}>
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    {canCorrect && (memberDecided(o)
                      ? <span className="rounded-full bg-ulink-teal/10 px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wide text-ulink-teal-dark">Decided</span>
                      : <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wide text-amber-800"><AlertTriangle size={12} /> Needs your decision</span>)}
                    <span className="font-medium text-slate-800">{o.label}</span>
                    {o.item === 'member:balance' && <span className="rounded-full bg-red-100 px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wide text-red-700">Suggestion to reject</span>}
                  </div>
                  <ReasonText text={o.note} />
                  {check && (
                    <details className="mt-1 text-xs text-slate-600">
                      <summary className="cursor-pointer font-medium text-ulink-teal-dark">What to do</summary>
                      <dl className="mt-1 space-y-1 pl-3">
                        <div><dt className="inline font-semibold">What it checks: </dt><dd className="inline">{check.does}</dd></div>
                        <div><dt className="inline font-semibold">What you can do: </dt><dd className="inline">{check.reviewerCan.join('. ')}</dd></div>
                        {check.riskIfOk && <div><dt className="inline font-semibold">Risk if you mark it OK: </dt><dd className="inline">{check.riskIfOk}</dd></div>}
                      </dl>
                    </details>
                  )}
                  {canCorrect && !hasDraft(o) && (
                    <div className="mt-2 flex flex-wrap gap-2">
                      {o.item === CONTRACT_EXCLUSION_ITEM ? (
                        // A policy contract exclusion (SYSTEM_5): the reviewer reads the clause, the confidence and the
                        // AI's reason above, then answers — both with a reason.
                        <>
                          <Button size="sm" onClick={() => openDraft(o.item, o, true, 'check')} className={okButton}><Check size={14} /> Does not apply</Button>
                          <Button size="sm" onClick={() => openDraft(o.item, o, true, 'exception')} className="border border-ulink-orange bg-white text-ulink-orange-dark shadow-none hover:bg-ulink-orange/10">Let it go on (no STP)</Button>
                        </>
                      ) : (
                        // A short balance or an exclusion in IAS (SYSTEM_5): the only action is a bypass with a reason.
                        <Button size="sm" aria-label={`${isBypassItem(o.item) ? 'Bypass' : 'Mark OK'}: ${o.label}`} onClick={() => openDraft(o.item, o, true)} className={okButton}>
                          <Check size={14} /> {isBypassItem(o.item) ? 'Bypass' : 'Mark OK'}
                        </Button>
                      )}
                    </div>
                  )}
                  {draftForm(o.item, check?.riskIfOk)}
                </li>
              );
            })}
          </ul>
        </section>
      )}
      {/* Only while a person can edit it: read-only, "other" reads as what IAS got (owner, 2026-11-16, AYA-CL-26016756). */}
      {canCorrect && choiceValues.length > 0 && (
        <section className="mb-4">
          <h3 className="mb-1 text-xs font-semibold uppercase tracking-wide text-slate-500">Used for the IAS claim</h3>
          <ul className="divide-y divide-slate-900/5">
            {choiceValues.map((o) => (
              <li key={o.item} className="py-2 text-sm">
                <span className="font-medium text-slate-800">{o.label}</span>{' '}
                <span className="text-slate-700">"{o.current == null ? 'not read' : String(o.current)}"</span>
                {canCorrect && !hasDraft(o) && (
                  <button onClick={() => openDraft(o.item, o)} className="ml-3 text-xs text-ulink-orange-dark hover:underline">✎ Edit</button>
                )}
                {draftForm(o.item)}
              </li>
            ))}
          </ul>
        </section>
      )}
      {decisions.length > 0 && (
        // Closed when every line passed (owner, 2026-11-16): open by itself when one needs attention.
        <details className="mb-4" open={decisions.some((l) => l.status !== 'ok' || l.review) || undefined}>
          <summary className="mb-1 cursor-pointer text-xs font-semibold uppercase tracking-wide text-slate-500">
            Member and claim{decisions.some((l) => l.status !== 'ok' || l.review) ? '' : ` · ${decisions.length} passed`}
          </summary>
          <ul className="divide-y divide-slate-900/5">
            {decisions.map((l) => (
              <li key={`${l.area}-${l.decision}`} className="py-2 text-sm">
                <span className="font-medium text-slate-800">{l.decision}</span>: {l.result}
                {l.confidence != null && <span className="ml-2"><ConfidenceBadge confidence={l.confidence} failed={l.status === 'issue'} /></span>}
                <ReasonText text={l.why} />
              </li>
            ))}
          </ul>
        </details>
      )}
      {restores.length > 0 && (
        <section className="mb-4">
          <h3 className="mb-1 text-xs font-semibold uppercase tracking-wide text-slate-600">Vouchers removed by a person · {restores.length}</h3>
          <ul className="divide-y divide-slate-900/5">
            {restores.map((o) => (
              <li key={o.item} className="py-2 text-sm">
                <p className="text-slate-700">Voucher {o.voucher}: {o.note} Not checked and not sent to IAS.</p>
                {canCorrect && !hasDraft(o) && (
                  <Button size="sm" variant="ghost" onClick={() => openDraft(`restore|${o.item}`, o)} className="mt-1 border border-slate-400 text-slate-700 shadow-none">
                    <Undo2 size={14} /> {o.label}
                  </Button>
                )}
                {draftForm(`restore|${o.item}`)}
              </li>
            ))}
          </ul>
        </section>
      )}
      {canCorrect && requestsAllowed && (!saveBelow || claimBelow) && (
        // The reviewer's own request lines (SYSTEM_5 review actions 4.10): what the customer must send or fix that the
        // checklist does not cover. Saved with the decisions; they go out with the request, never in an automatic email.
        <section className="mb-4 rounded-lg border border-slate-900/10 bg-white/70 p-3">
          <h3 className="mb-1 text-xs font-semibold uppercase tracking-wide text-slate-600">Your own request lines</h3>
          {openRequestLines.length > 0 && (
            <ul className="mb-2 list-disc pl-5 text-sm text-slate-600">{openRequestLines.map((l) => <li key={l}>{l} <span className="text-xs text-slate-400">(already asked)</span></li>)}</ul>
          )}
          {newLines.length > 0 && (
            <ul className="mb-2 space-y-1 text-sm">
              {newLines.map((l) => (
                <li key={l} className="flex items-center gap-2">
                  <span className="min-w-0 flex-1">{l}</span>
                  <Button size="sm" variant="ghost" aria-label={`Remove: ${l}`} onClick={() => setNewLines((ls) => ls.filter((x) => x !== l))} className="shadow-none"><X size={14} /></Button>
                </li>
              ))}
            </ul>
          )}
          <form
            className="flex gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              const text = lineText.trim();
              if (text && !newLines.includes(text) && !openRequestLines.includes(text)) setNewLines((ls) => [...ls, text]);
              setLineText('');
            }}
          >
            <input
              value={lineText}
              onChange={(e) => setLineText(e.target.value)}
              maxLength={300}
              placeholder="e.g. Please send the original pharmacy receipt"
              className="min-w-0 flex-1 rounded-lg border border-slate-900/10 bg-white px-2.5 py-1.5 text-sm outline-none focus:border-ulink-orange focus:ring-2 focus:ring-ulink-orange/20"
            />
            <Button size="sm" type="submit" variant="ghost" disabled={!lineText.trim() || openRequestLines.length + newLines.length >= 10} className="shadow-none"><Plus size={14} /> Add line</Button>
          </form>
        </section>
      )}
      {changes > 0 && (
        <div className="sticky bottom-0 mt-4 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-ulink-orange/30 bg-white px-3 py-2 shadow-glass">
          <p className="text-sm text-slate-700">
            {decideAll
              ? `${decidedCount} of ${needDecision} decided.${allDecided ? '' : ' Decide all findings to save.'}`
              : `${pending.length - notReady} decision${pending.length - notReady === 1 ? '' : 's'} ready.`}
            {notReady ? ` ${notReady} not complete.` : ''}
            {newLines.length ? ` ${newLines.length} new request line${newLines.length === 1 ? '' : 's'}.` : ''}
            {saveBelow && ' Saved with the claim preparation below, in one save.'}
            {!allDecided && firstOpen && (
              <button type="button" onClick={() => document.getElementById(`finding-${firstOpen.key}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' })} className="ml-2 font-medium text-ulink-orange-dark underline">
                Go to the next one
              </button>
            )}
          </p>
          <div className="flex gap-2">
            <Button variant="ghost" disabled={saveAll.isPending} onClick={() => { setDrafts({}); setDone({}); setNewLines([]); }}>Discard all</Button>
            {saveBelow ? (
              <Button onClick={() => document.getElementById('preparation-save')?.scrollIntoView({ behavior: 'smooth', block: 'center' })}>Go to save</Button>
            ) : (
              <AlertDialog.Root open={reviewOpen} onOpenChange={setReviewOpen}>
                <AlertDialog.Trigger asChild>
                  <Button disabled={notReady > 0 || !allDecided || saveAll.isPending}>Review and save</Button>
                </AlertDialog.Trigger>
                <AlertDialog.Portal>
                  <AlertDialog.Overlay className="fixed inset-0 z-40 bg-slate-900/30 backdrop-blur-sm" />
                  <AlertDialog.Content className="fixed left-1/2 top-1/2 z-50 max-h-[85vh] w-[calc(100%-2rem)] max-w-lg -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-xl2 bg-white p-5 shadow-glass">
                    <AlertDialog.Title className="text-sm font-semibold text-slate-900">Save {changes} change{changes === 1 ? '' : 's'}?</AlertDialog.Title>
                    <AlertDialog.Description asChild>
                      <div className="mt-2 text-sm text-slate-600">
                        <ul className="list-disc space-y-1 pl-5">
                          {pending.map((d) => <li key={`${d.ask ? 'ask' : d.option.kind}:${d.option.item}`}>{draftLine(d)}</li>)}
                          {newLines.map((l) => <li key={`line:${l}`}>New request line: {l}</li>)}
                        </ul>
                        <p className="mt-3">
                          {sendsRequest && !emailsOn
                            ? 'The case is checked again at once. The customer is not emailed (switched off on System settings): ask them yourself for the items you chose.'
                            : sendsRequest
                            ? 'The case is checked again at once, then the customer gets the request. The items you marked OK are left out.'
                            : 'The case is checked again at once.'}{' '}
                          Each decision is logged with your name and reason.
                        </p>
                      </div>
                    </AlertDialog.Description>
                    <div className="mt-4 flex justify-end gap-2">
                      <AlertDialog.Cancel asChild><Button variant="ghost">Back</Button></AlertDialog.Cancel>
                      <Button disabled={saveAll.isPending} onClick={() => saveAll.mutate()}>{saveAll.isPending ? 'Saving…' : sendsRequest && emailsOn ? 'Save and send the request to the customer' : 'Save all and check again'}</Button>
                    </div>
                    {saveAll.isError && <p className="mt-3 text-sm text-red-600">{(saveAll.error as Error).message}</p>}
                  </AlertDialog.Content>
                </AlertDialog.Portal>
              </AlertDialog.Root>
            )}
          </div>
          {saveAll.isError && <p className="w-full text-sm text-red-600">{(saveAll.error as Error).message}</p>}
        </div>
      )}
    </div>
  );
}
