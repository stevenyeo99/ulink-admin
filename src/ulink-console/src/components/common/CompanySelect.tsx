import { useCompanies } from '../../hooks/useCases';
import type { Source } from '../../types/pipeline';

/** One company's cases or numbers (Overview, Cases): every company that has a case; AYAS = all individual policies. */
export function CompanySelect({ value, source, onChange }: { value: string; source?: Source; onChange: (company: string) => void }) {
  const { data } = useCompanies(source);
  const companies = data?.companies ?? [];
  // The chosen one stays listed when it has no case in this flow (Email / API tab, an old link).
  const options = value && !companies.includes(value) ? [value, ...companies] : companies;
  return (
    <label>
      <span className="sr-only">Company</span>
      <select
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="max-w-[18rem] rounded-full border border-slate-900/10 bg-white/80 py-2 pl-4 pr-8 text-sm text-slate-700 focus:border-ulink-teal focus:outline-none focus:ring-2 focus:ring-ulink-teal/30"
      >
        <option value="">All companies</option>
        {options.map((c) => (
          <option key={c} value={c}>
            {c}
          </option>
        ))}
      </select>
    </label>
  );
}
