import clsx from 'clsx';
import { companyColumn } from './companyColumn';
import { CaseStatusPill } from './CaseStatusPill';
import type { Column } from '../common/DataTable';
import { WaitingCell } from '../common/WaitingCell';
import type { ReviewQueueItem } from '../../types/case';
import type { SourceView } from '../../hooks/useSource';
import { SourceTag } from '../common/SourceTag';

const REASON_STYLE: Record<string, string> = {
  'System issue': 'bg-red-100 text-red-700',
  'Data mismatch': 'bg-ulink-orange/15 text-ulink-orange-dark',
  'Rule hold': 'bg-violet-100 text-violet-700',
  Unreadable: 'bg-amber-100 text-amber-800',
  'AI unsure': 'bg-sky-100 text-sky-800',
  'Request to send': 'bg-amber-100 text-amber-800',
  'Claim preparation': 'bg-indigo-100 text-indigo-700',
  'Reviewer checklist open': 'bg-ulink-teal/15 text-ulink-teal-dark',
};

/** The Review Queue's columns (Review queue page; reusable wherever queued cases are listed). */
export function reviewColumns(source: SourceView): Column<ReviewQueueItem>[] {
  return [
    {
      key: 'reason',
      header: 'Why',
      render: (i) => (
        <span className={clsx('inline-flex whitespace-nowrap rounded-full px-2.5 py-1 text-xs font-semibold', REASON_STYLE[i.reason] ?? 'bg-slate-100 text-slate-600')}>
          {i.reason}
        </span>
      ),
    },
    {
      key: 'check',
      header: 'What to check',
      className: 'max-w-md',
      render: (i) => (
        <>
          <span className="text-slate-800">{i.check}</span>
          {i.claim && <span className="block text-xs text-ulink-teal-dark">Being reviewed by {i.claim.name}</span>}
          {i.pointCount > 1 && <span className="block text-xs text-slate-500">{i.pointCount - 1} more point(s) on the case page</span>}
        </>
      ),
    },
    {
      key: 'claim',
      header: source === 'API' ? 'IAS claim' : 'Claim',
      render: (i) => (
        <>
          {source === 'ALL' && <SourceTag source={i.source} />}
          <span className="text-slate-800">{i.claimNo ?? (i.source === 'API' ? '—' : i.recognizedType ?? '—')}</span>
          {i.tpaCaseNumber && <span className="block whitespace-nowrap text-xs text-slate-500">{i.tpaCaseNumber}</span>}
        </>
      ),
    },
    companyColumn,
    { key: 'status', header: 'Status', render: (i) => <CaseStatusPill status={i.currentStatus} /> },
    { key: 'waiting', header: 'Last change', render: (i) => <WaitingCell updatedAt={i.updatedAt} overdue={i.overdue} waitingWorkingDays={i.waitingWorkingDays} /> },
  ];
}
