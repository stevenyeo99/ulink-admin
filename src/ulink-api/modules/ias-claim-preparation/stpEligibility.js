const { StpRule, StpBlockedDiagnosis, StpBlockedBenefit } = require('../../db/models');
const { getSettings } = require('../settings/settings');

const amount = (n) => Number(n).toLocaleString('en-US');

/**
 * STP (straight-through processing) decision from the rules set on the console Settings page
 * (ulink_stp_rules + ulink_stp_blocked_diagnoses + ulink_stp_blocked_benefits). Pure — rules are passed in.
 *
 * A case is STP only when nothing below blocks it; every block is kept as a reason:
 * - a line has no IAS benefit type (the AI couldn't pick one) — no rule can apply;
 * - no rule for the case type + benefit type + currency, or the rule says STP not allowed;
 * - the case's lines of one benefit type add up to more than that type's limit;
 * - the diagnosis code starts with a blocked prefix (R69 = diagnosis not found);
 * - a voucher's benefit type + head is on the never-STP benefit list (e.g. OP/VACC) — the type rule still decides the
 *   other vouchers, and the voucher still counts in its type's total;
 * - switch "open review point blocks STP" on (settings) and the case has an open review point — the
 *   AI was unsure, a possible exclusion, … (openReviewPoints: [{ decision, reason }]) — a person checks first.
 *
 * - switch "vitamins / supplements: a person approves" on (settings) and a voucher has them (vitaminVouchers: the
 *   voucher numbers) — SYSTEM_4 E4-10.
 *
 * Returns { isStp, source, currency, diagCode, benefits: [{ benefitType, total, allowed, limit }], reasons }.
 */
function evaluateStp({ rules, blockedDiagnoses, blockedBenefits = [], blockOnReviewPoints = false, blockVitamins = false }, { source, currency, lines, diagCode, openReviewPoints = [], vitaminVouchers = [], balanceBypassed = false, checksOff = [], exclusionLetThrough = false, sameDateLetThrough = false, contractExclusionLetThrough = false, diagnosisFromMedicalRecord = false, formDiagCode = null, diagnosisConflict = false, noteNotOnPage = false }) {
  const reasons = [];
  const totals = new Map();
  for (const { benefitType, subtotal } of lines) {
    if (!benefitType) {
      reasons.push('A voucher has no benefit type, so no STP rule applies.');
      continue;
    }
    totals.set(benefitType, (totals.get(benefitType) ?? 0) + (subtotal ?? 0));
  }
  if (lines.length === 0) reasons.push('The claim has no invoice lines.');

  const benefits = [...totals].map(([benefitType, total]) => {
    const rule = rules.find((r) => r.caseSource === source && r.benefitType === benefitType && r.currency === currency);
    const limit = rule?.amountLimit == null ? null : Number(rule.amountLimit);
    const allowed = Boolean(rule?.stpAllowed);
    if (!rule) reasons.push(`No STP rule for ${benefitType} in ${currency}.`);
    else if (!allowed) reasons.push(`${benefitType} is not allowed for STP.`);
    else if (limit == null || total > limit) {
      reasons.push(limit == null ? `${benefitType} has no amount limit set.` : `${benefitType} ${amount(total)} ${currency} > limit ${amount(limit)}.`);
    }
    return { benefitType, total, allowed, limit };
  });

  lines.forEach(({ benefitType, benefitHead }, i) => {
    const same = (a, b) => String(a).toUpperCase() === String(b).toUpperCase();
    const hit = benefitHead && blockedBenefits.find((b) => same(b.benefitType, benefitType) && same(b.benefitHead, benefitHead));
    if (hit) reasons.push(`Voucher ${i + 1} is ${benefitType}/${benefitHead}, which is on the never-STP list${hit.note ? ` (${hit.note})` : ''}.`);
  });

  // The claim form's own code counts too when the doctor's note gave another one (formDiagCode).
  const onList = (code) => code && blockedDiagnoses.find((d) => code.toUpperCase().startsWith(d.codePrefix.toUpperCase()));
  const blockedCode = [diagCode, formDiagCode].find(onList);
  const blocked = onList(blockedCode);
  if (blocked) reasons.push(`Diagnosis ${blockedCode}${blockedCode === diagCode ? '' : ' of the claim form'} is on the never-STP list (${blocked.codePrefix}${blocked.note ? `: ${blocked.note}` : ''}).`);

  if (noteNotOnPage) reasons.push('The AI could not read the doctor\'s note, so the diagnosis comes from the claim form — a person approves.');
  if (diagnosisConflict) reasons.push(`The claim form gives another diagnosis (${formDiagCode}) than the doctor's note (${diagCode}) — a person approves.`);

  // A code the AI took from the doctor's note (UAT AYA-CL-26035164, owner 2026-11-11 and 2026-12-30: note first):
  // it does not block STP (an unsure one already stops the case for a person), but the STP line says where it came from.
  const notes = diagnosisFromMedicalRecord ? [`Diagnosis ${diagCode} was taken from the doctor's note.`] : [];

  if (blockVitamins && vitaminVouchers.length) {
    reasons.push(`Vitamins / supplements on voucher${vitaminVouchers.length > 1 ? 's' : ''} ${vitaminVouchers.join(', ')} — a person approves.`);
  }

  // A short balance a person bypassed at member review (SYSTEM_5 member balance, owner 2026-10-26): never STP, whatever
  // the switches.
  if (balanceBypassed) reasons.push('The member balance was not enough (a person let the case go on) or could not be checked before the claim — a person approves.');

  // A possible exclusion in IAS a person let through at member review (SYSTEM_5 member exclusion): a person approves.
  if (exclusionLetThrough) reasons.push('A possible member or policy exclusion in IAS was let through by a person, or the exclusions could not be checked — a person approves.');

  // Another claim in IAS with the same incurred date, let through by a person, or not checked (owner 2026-11-12).
  if (sameDateLetThrough) reasons.push('IAS has a claim with the same incurred date that a person let through, or the IAS claims could not be checked — a person approves.');

  // A possible policy contract exclusion a person let go on, or not checked because the member check was overridden
  // first (SYSTEM_5 contract exclusion): a person approves.
  if (contractExclusionLetThrough) reasons.push('A possible policy contract exclusion was let go on by a person, or was not checked — a person approves.');

  // A check that can stop a case is switched off (AI checklist, SYSTEM_5 phase B, Q2): a person approves.
  if (checksOff.length) reasons.push(`A check is switched off (${checksOff.join(', ')}) — a person approves.`);

  if (blockOnReviewPoints && openReviewPoints.length) {
    reasons.push(`Open review point${openReviewPoints.length > 1 ? 's' : ''}: ${openReviewPoints.map((p) => `${p.decision} (${p.reason})`).join('; ')} — a person checks first.`);
  }

  return { isStp: reasons.length === 0, source, currency, diagCode: diagCode ?? null, benefits, reasons, notes };
}

async function stpDecision(input) {
  const [rules, blockedDiagnoses, blockedBenefits, settings] = await Promise.all([
    StpRule.findAll(), StpBlockedDiagnosis.findAll(), StpBlockedBenefit.findAll(), getSettings(),
  ]);
  return evaluateStp({ rules, blockedDiagnoses, blockedBenefits, blockOnReviewPoints: settings.stpBlockOnReviewPoints, blockVitamins: settings.vitaminsBlockStp }, input);
}

module.exports = { stpDecision, evaluateStp };
