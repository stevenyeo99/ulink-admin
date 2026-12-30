const { sequelize, Case, CaseEvent, ApiCaseStep } = require('../../db/models');
const { findCandidates, findByCode, findByText } = require('../../modules/icd10/lookup');
const { uniqueBenefitCandidates } = require('../../modules/shared/iasBenefits');
const { voucherKey, choiceFor, sameDiagnosis, diagnosisSource, doctorNoteOf } = require('../../modules/ias-claim-preparation/preparationReview');
const { requiredComment } = require('./casesController');
const { endClaim } = require('../../modules/case-claim/claim');
const { markFor, BEING_CHECKED } = require('../../modules/review-lane/marker');
const { MIN_REASON_LENGTH } = require('../../modules/ai-feedback/corrections');
const reviewLane = () => require('../../modules/review-lane/lane'); // at call time: the lane loads every job module
const logger = require('../../utils/logger');

// A person decides what the AI wasn't sure of in claim preparation (owner, 2026-10-20): an API case stops at
// API_PREPARATION_REVIEW (switches holdUnsureDiagnosis / holdUnsureBenefit / holdUnsureVitamin, api-claim-preparation)
// — the diagnosis code, a voucher's benefit, a voucher's manual rejection (vitamins / supplements), or several. The choices are a 'preparation-review' step; claim preparation runs again with
// them and never asks the AI for those again. Nothing goes to IAS from here.
const STATUS = 'API_PREPARATION_REVIEW';
// The document stop (UAT 17/11, owner 2026-11-19): the document check ran claim preparation as a preview, and the person
// decides the claim preparation here too, in the same visit. The choices are kept and the case does not move: the
// person's document decision moves it, and claim preparation then uses the choices.
const DOCUMENT_STOPS = ['API_DOCUMENTS_REVIEW', 'API_DOCUMENTS_UNSURE'];
const NEXT = 'API_READY_FOR_CLAIM_PREPARATION';
const BLOCK_NAME = 'preparation-review';

const latestDone = (steps, job) => steps.filter((s) => s.job === job && s.status === 'DONE').at(-1)?.output || null;
const bad = (res, message) => res.status(400).json({ error: { message, status: 400 } });

/**
 * POST /api/cases/:id/preparation — { diagCode?, benefits?: [{ voucher, benefitType, benefitHead }],
 * rejections?: [{ voucher, amount, remark }], comment }. Super admin. A rejection is the voucher's manual rejection for
 * vitamins / supplements (IAS man_rej set 1), on any voucher: amount null = none on that voucher; otherwise more than 0,
 * at most the voucher's amount, with a remark. Only at API_PREPARATION_REVIEW. Everything the stop asked for must be decided: the diagnosis when it was
 * unsure, every flagged voucher. A code must be in the ICD-10 table; a benefit type + head must be on the member's own
 * plan. All or nothing. Earlier choices on vouchers not sent stay. The AI's own picks are kept beside the person's.
 * recheck: true — saved with corrections (the review page's one save): the choices are kept, the case does not move and
 * stays claimed; the corrections that follow move it back to the document check, and claim preparation then uses them.
 */
async function choosePreparation(req, res) {
  const comment = requiredComment(req, res, 'you chose these', { min: MIN_REASON_LENGTH });
  if (comment === null) return undefined;
  const caseRecord = await Case.findByPk(req.params.id);
  if (!caseRecord) return res.status(404).json({ error: { message: `Case ${req.params.id} not found`, status: 404 } });
  if (caseRecord.reviewPendingAt) return res.status(409).json({ error: { message: BEING_CHECKED, status: 409 } });
  const atDocumentStop = DOCUMENT_STOPS.includes(caseRecord.currentStatus);
  if (caseRecord.source !== 'API' || (caseRecord.currentStatus !== STATUS && !atDocumentStop)) return bad(res, 'This case is not waiting for the claim preparation check.');

  const steps = await ApiCaseStep.findAll({ where: { caseId: caseRecord.id }, order: [['createdAt', 'ASC']] });
  const preview = atDocumentStop ? latestDone(steps, 'api-document-checking')?.preparationPreview : null;
  const meta = atDocumentStop ? (preview?.claimPrepMeta && { ...preview.claimPrepMeta, review: preview.review }) : latestDone(steps, 'api-claim-preparation')?.claimPrepMeta;
  const recognized = latestDone(steps, 'api-claim-recognition')?.extractedFields;
  const items = recognized?.invoices?.items || [];
  // The diagnosis's own text, before translation; a preparation from before it was kept: from the recognition.
  const sourceNow = meta?.diagnosis?.source ?? diagnosisSource(recognized?.medical);
  const note = doctorNoteOf(recognized);
  const plan = uniqueBenefitCandidates(latestDone(steps, 'api-member-verification')?.iasMemberInfoResponse?.payload?.memberPlans);
  const previous = latestDone(steps, BLOCK_NAME);
  if (!meta) return bad(res, 'The claim has not been prepared yet.');
  const review = { diagnosis: false, vouchers: [], rejections: [], ...meta.review };
  // The amount check is still open (api-claim-preparation): it is decided by a correction, saved with these choices.
  if (review.amount && !atDocumentStop && req.body?.recheck !== true) return bad(res, 'Amounts: correct the voucher amounts or mark the amount check OK, then save all and check again.');

  // Diagnosis: a code from the table; required when the stop asked for it. The AI's pick: before any person's.
  const { diagCode } = req.body || {};
  let diagnosis = null;
  if (typeof diagCode === 'string' && diagCode.trim()) {
    const code = await findByCode(diagCode.trim());
    if (!code) return bad(res, 'Diagnosis: choose an ICD-10 code from the list or the search.');
    const { text = null, source: _source, translation, chosen, review: _review, ...ai } = meta.diagnosis || {};
    diagnosis = { ...code, text, source: sourceNow, note, aiPick: chosen && previous?.diagnosis ? previous.diagnosis.aiPick : ai };
  } else if (previous?.diagnosis && sameDiagnosis(previous.diagnosis, { source: sourceNow, text: meta.diagnosis?.text ?? null, note })) {
    // An earlier choice for the same diagnosis text stays, and counts as decided (the review page shows it, UAT 17/11).
    diagnosis = previous.diagnosis;
  } else if (review.diagnosis) {
    return bad(res, 'Diagnosis: choose the code — the AI was not sure of it.');
  }

  // Benefits: a voucher of this case, a type + head on the member's own plan; every flagged voucher decided.
  const sent = Array.isArray(req.body?.benefits) ? req.body.benefits : [];
  const benefits = [];
  for (const b of sent) {
    const i = Number.isInteger(b?.voucher) ? b.voucher : -1;
    const name = `Voucher ${i + 1}`;
    if (!items[i]) return bad(res, 'Benefit: choose for a voucher of this claim.');
    if (benefits.some((x) => x.voucher === i)) return bad(res, `${name}: chosen twice.`);
    const head = b.benefitHead || null;
    if (!plan.some((c) => c.type === b.benefitType && (c.head || null) === head)) {
      return bad(res, `${name}: ${b.benefitType || '(no type)'} / ${head || '(no head)'} is not on the member's plan.`);
    }
    const line = meta.lines?.[i] || {};
    const earlier = (previous?.benefits || []).find((x) => x.voucher === i);
    const { chosen, ...ai } = line;
    benefits.push({ voucher: i, key: voucherKey(items[i]), benefitType: b.benefitType, benefitHead: head, aiPick: chosen && earlier ? earlier.aiPick : ai });
  }
  // Earlier choices on vouchers not sent this time stay, while their voucher is the same (choiceFor: also under another
  // number) and the pair is still on the member's plan, and count as decided.
  for (const [i, item] of items.entries()) {
    const b = benefits.some((x) => x.voucher === i) ? null : choiceFor(previous?.benefits, i, item);
    if (b && plan.some((c) => c.type === b.benefitType && (c.head || null) === (b.benefitHead || null))) benefits.push(b);
  }
  // removing: the vouchers removed in the same save (the review page's one save, UAT 17/11) need no choice.
  const removing = new Set(Array.isArray(req.body?.removing) ? req.body.removing : []);
  const missing = review.vouchers.filter((i) => !removing.has(i) && !benefits.some((b) => b.voucher === i));
  if (missing.length) return bad(res, `Benefit: choose for voucher ${missing.map((i) => i + 1).join(', ')} — the AI was not sure.`);

  // Manual rejections: a voucher of this case; every voucher the stop flagged decided (a rejection or none).
  const sentRejections = Array.isArray(req.body?.rejections) ? req.body.rejections : [];
  const rejections = [];
  for (const r of sentRejections) {
    const i = Number.isInteger(r?.voucher) ? r.voucher : -1;
    const name = `Voucher ${i + 1}`;
    if (!items[i]) return bad(res, 'Manual rejection: choose a voucher of this claim.');
    if (rejections.some((x) => x.voucher === i)) return bad(res, `${name}: manual rejection set twice.`);
    const key = voucherKey(items[i]);
    if (r.amount == null) {
      rejections.push({ voucher: i, key, amount: null, remark: null });
      continue;
    }
    const remark = typeof r.remark === 'string' ? r.remark.trim() : '';
    if (typeof r.amount !== 'number' || !Number.isFinite(r.amount) || r.amount <= 0) return bad(res, `${name}: the rejected amount must be more than 0.`);
    if (typeof key.subtotal === 'number' && r.amount > key.subtotal) return bad(res, `${name}: the rejected amount is more than the voucher (${key.subtotal.toLocaleString('en-US')}).`);
    if (!remark) return bad(res, `${name}: write the remark for the rejected amount.`);
    if (remark.length > 500) return bad(res, `${name}: the remark is longer than 500 characters.`);
    rejections.push({ voucher: i, key, amount: r.amount, remark });
  }
  for (const [i, item] of items.entries()) {
    const r = rejections.some((x) => x.voucher === i) ? null : choiceFor(previous?.rejections, i, item);
    if (r) rejections.push(r);
  }
  const undecided = review.rejections.filter((i) => !removing.has(i) && !rejections.some((r) => r.voucher === i));
  if (undecided.length) return bad(res, `Manual rejection: set it for voucher ${undecided.map((i) => i + 1).join(', ')} — the AI was not sure of its vitamins / supplements.`);
  if (!diagnosis && !benefits.length && !rejections.length) return bad(res, 'Choose the diagnosis code, a benefit or a manual rejection.');
  // Earlier choices count as decided, but a save must bring something new (a choice, or a recheck with corrections).
  const sentAny = (typeof diagCode === 'string' && diagCode.trim()) || sent.length || sentRejections.length;
  if (!sentAny && req.body?.recheck !== true) return bad(res, 'Nothing new to save: your earlier choices are already kept.');

  const by = req.user.name ? `${req.user.name} (${req.user.username})` : req.user.username;
  const what = [
    diagnosis && diagnosis !== previous?.diagnosis && `diagnosis ${diagnosis.diagCode} (AI: ${diagnosis.aiPick?.pick?.diagCode ?? 'none'})`,
    ...benefits.filter((b) => sent.some((s) => s.voucher === b.voucher))
      .map((b) => `voucher ${b.voucher + 1} ${b.benefitType}/${b.benefitHead ?? '-'} (AI: ${b.aiPick?.pick ? `${b.aiPick.pick.benefitType}/${b.aiPick.pick.benefitHead ?? '-'}` : 'none'})`),
    ...rejections.filter((r) => sentRejections.some((s) => s?.voucher === r.voucher))
      .map((r) => `voucher ${r.voucher + 1} manual rejection ${r.amount == null ? 'none' : `${r.amount.toLocaleString('en-US')} MMK`}`),
  ].filter(Boolean).join('; ');
  const recheck = req.body?.recheck === true || atDocumentStop;
  const status = caseRecord.currentStatus;
  const next = recheck ? status : NEXT;
  const now = new Date();
  const moved = await sequelize.transaction(async (transaction) => {
    // Saved with corrections (recheck): the corrections move and mark the case, not this choice.
    const [count] = await Case.update({ currentStatus: next, ...(recheck ? {} : markFor(caseRecord, by)) }, { where: { id: caseRecord.id, currentStatus: status }, transaction });
    if (count !== 1) return false;
    await ApiCaseStep.create({
      caseId: caseRecord.id, job: BLOCK_NAME, status: 'DONE', input: null,
      output: { diagnosis, benefits, rejections, by, comment }, startedAt: now, finishedAt: now,
    }, { transaction });
    await CaseEvent.create({
      caseId: caseRecord.id, blockName: BLOCK_NAME, prevStatus: status, newStatus: next, reasonCode: 'MANUAL_PREPARATION',
      message: `Chosen by ${by}: ${what || 'earlier choices kept'}${atDocumentStop ? ' (at the document stop: used when the documents are decided)' : recheck ? ' (saved with corrections: checked again first)' : ''} — comment: ${comment}`,
    }, { transaction });
    return true;
  });
  if (!moved) return res.status(409).json({ error: { message: 'The case changed while you were reviewing it. Reload the page and check again.', status: 409 } });
  if (recheck) return res.json({ caseId: caseRecord.id, currentStatus: status });
  await endClaim(caseRecord.id, req.user.username); // the holder decided the case — their own claim ends (SYSTEM_4 E4-22)
  reviewLane().triggerReviewLane(caseRecord.source); // SYSTEM_5 review lane: processed at once
  logger.info('Claim preparation decided by a person', { caseId: caseRecord.id, diagnosis: diagnosis?.diagCode ?? null, vouchers: sent.length, rejections: sentRejections.length, username: req.user.username });
  return res.json({ caseId: caseRecord.id, currentStatus: NEXT });
}

/**
 * GET /api/cases/:id/diagnosis-candidates?text= — ICD-10 codes nearest to the text (an exact scan: several seconds).
 * &match=text: codes or descriptions that contain the text (autocomplete, from 2 characters).
 */
async function searchDiagnosis(req, res) {
  const text = typeof req.query.text === 'string' ? req.query.text.trim() : '';
  const byText = req.query.match === 'text';
  if (text.length < (byText ? 2 : 3)) return bad(res, `Type at least ${byText ? 2 : 3} characters.`);
  try {
    return res.json({ candidates: byText ? await findByText(text) : await findCandidates(text, { topK: 10 }) });
  } catch (error) {
    logger.error('diagnosis search failed', { caseId: req.params.id, error: error.message });
    return res.status(502).json({ error: { message: 'The ICD-10 search is not available right now. Pick from the AI candidates, or try again.', status: 502 } });
  }
}

module.exports = { choosePreparation, searchDiagnosis };
