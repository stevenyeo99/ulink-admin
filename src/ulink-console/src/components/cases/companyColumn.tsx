import type { Column } from '../common/DataTable';
import type { PolicyNames } from '../../types/case';

/** Company (AYAS for an individual policy) with the insured person under it: the same on every case list. */
export const companyColumn: Column<PolicyNames> = {
  key: 'company',
  header: 'Company / insured',
  className: 'max-w-[14rem]',
  render: (c) => (
    <>
      <span className="text-slate-800">{c.company ?? '—'}</span>
      {c.claimant && <span className="block text-xs text-slate-500">{c.claimant}</span>}
    </>
  ),
};
