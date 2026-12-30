import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Archive } from 'lucide-react';
import { closeCase, reopenCase } from '../../api/casesApi';
import { Button } from '../common/Button';
import type { CaseCloseInfo } from '../../types/case';

/**
 * Close a stuck case that was finished outside the system, or reopen it (ulink-api modules/case-close/close.js). Shown
 * only when one of the two is possible. The case leaves the work lists; IAS is not changed.
 */
export function CaseClosePanel({ caseId, close }: { caseId: string; close: CaseCloseInfo }) {
  const queryClient = useQueryClient();
  const [comment, setComment] = useState('');
  const run = useMutation({
    mutationFn: () => (close.closed ? reopenCase : closeCase)(caseId, comment.trim()),
    onSuccess: () => {
      setComment('');
      for (const key of ['case', 'cases', 'review-queue', 'cases-overview', 'approvals', 'reviewed']) queryClient.invalidateQueries({ queryKey: [key] });
    },
  });
  if (!close.allowed && !close.closed) return null;
  const label = close.closed ? 'Reopen case' : 'Close case';

  return (
    <section className="mb-6 rounded-xl2 border border-slate-900/10 bg-white/80 p-5 shadow-glass backdrop-blur-xl">
      <h2 className="inline-flex items-center gap-2 text-sm font-semibold text-slate-800"><Archive size={15} /> {label}</h2>
      <p className="mb-3 mt-1 text-sm text-slate-600">
        {close.closed
          ? 'The case goes back to the step where it was closed, and emails that waited can go out.'
          : 'Use this when the claim is already finished in IAS. The case leaves the work lists and sends no more emails. Its claim in IAS does not change.'}
      </p>
      {close.warning && <p className="mb-3 text-sm text-amber-700">{close.warning}</p>}
      <label className="block">
        <span className="mb-1 block text-sm font-medium text-slate-700">Why?</span>
        <textarea
          value={comment}
          onChange={(e) => setComment(e.target.value)}
          rows={2}
          placeholder={close.closed ? 'e.g. Closed by mistake.' : 'e.g. Assessed by hand in IAS.'}
          className="w-full rounded-lg border border-slate-900/10 bg-white px-3 py-2 text-sm text-slate-800 outline-none focus:border-ulink-orange focus:ring-2 focus:ring-ulink-orange/20"
        />
      </label>
      {run.isError && <p className="mt-2 text-sm text-red-600">{(run.error as Error).message}</p>}
      <Button variant="ghost" className="mt-3" disabled={comment.trim().length < 3 || run.isPending} onClick={() => run.mutate()}>
        {run.isPending ? 'Saving…' : label}
      </Button>
    </section>
  );
}
