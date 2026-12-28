/**
 * Extracted from ias-claim-preparation/benefitPicker.js (2026-09-14) — member-verification's
 * benefit-eligibility check (SOP §6.4) needs the exact same flattening of a member's plan
 * benefits as the claim-submission benefit picker already does, so this moved here instead
 * of being duplicated. No behavior change from the original.
 */

/**
 * The member's plan for a claim: the first IAS plan that is not a Thailand zone plan (STP-PROD_Fix 11/12 item 1: never
 * selected). By name, not by id: each zone has its own plan id. Null when there is none. Every reader of the member's
 * plan (benefits, coverage dates, balance, the claim's PlanId) goes through here.
 */
const isThailandPlan = (p) => /thailand/i.test(`${p?.plan?.PLAN_DESC ?? ''} ${p?.policyPlan?.POCY_PLAN_DESC ?? ''}`);
const claimPlan = (memberPlansRaw) => (memberPlansRaw || []).find((p) => !isThailandPlan(p)) || null;

/**
 * Flattens the member's plan's (claimPlan) coverageLimits[].benefits[] (the member's own plan — already
 * stored raw on Case.iasMemberInfoResponse) into unique {type, typeDesc, head, headDesc}
 * combos — the same benefit can appear under multiple coverageLimits rows (per-limit-type
 * groupings), so this is deliberately deduped before any caller uses it.
 */
function uniqueBenefitCandidates(memberPlansRaw) {
  const plan = claimPlan(memberPlansRaw);
  const coverageLimits = plan?.coverageLimits || [];
  const seen = new Map();

  for (const limit of coverageLimits) {
    for (const benefit of limit.benefits || []) {
      if (!benefit.benefit_type_code) continue;
      const key = `${benefit.benefit_type_code}|${benefit.benefit_head_code || ''}`;
      if (!seen.has(key)) {
        seen.set(key, {
          type: benefit.benefit_type_code,
          typeDesc: benefit.benefit_type_desc,
          head: benefit.benefit_head_code,
          headDesc: benefit.benefit_head_desc,
        });
      }
    }
  }
  return [...seen.values()];
}

module.exports = { uniqueBenefitCandidates, claimPlan };
