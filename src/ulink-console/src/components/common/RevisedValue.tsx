import { correctionsOn, valueText } from '../../lib/correctionDraft';
import type { AppliedCorrection } from '../../types/case';

/**
 * The value before and after a person's revise (STP-PROD_Fix 07/12 item 3): AI read "2025-10-08" → "2026-10-08". A voucher
 * row holds its amount and its date, so there each line names which. Nothing when the value was not revised.
 */
export function RevisedValue({ corrections, field }: { corrections: AppliedCorrection[]; field: string }) {
  return (
    <>
      {correctionsOn(corrections, field).map((c) => (
        <span key={c.item} className="block text-xs text-slate-600">
          {c.item === field ? '' : `${c.label}: `}AI read {valueText(c.aiValue)} → <span className="font-medium text-slate-800">{valueText(c.corrected)}</span>
        </span>
      ))}
    </>
  );
}
