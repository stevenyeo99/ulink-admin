// A claim never uses a Thailand zone plan (STP-PROD_Fix 11/12 item 1): the member's next plan gives the coverage dates,
// the benefits, the balance and the claim's PlanId. The plans are as in docs/imp/PROD/THAI_PLAN.json: Thailand first.
const { uniqueBenefitCandidates } = require('../modules/shared/iasBenefits');
const { memberPlanKey } = require('../modules/member-verification/balance');
const { evaluate } = require('../modules/member-verification/checks');
const { buildPayload } = require('../modules/ias-claim-preparation/payloadBuilder');
const { overrideCheck } = require('../modules/case-override/override');
const { catalog } = require('../modules/ai-checklist/catalog');

const plan = (id, desc, type, eff, exp) => ({
  EFF_DATE: eff, EXP_DATE: exp, plan: { PLAN_ID: id, REV_NO: '01', PLAN_DESC: desc },
  coverageLimits: [{ benefits: [{ benefit_type_code: type, benefit_head_code: 'OV' }] }],
});
const THAI = plan('2181', 'THAILAND ZONE 4', 'IP', '01012020', '12312020');
const LOCAL = plan('2180', '5IP, 5OP, 3VS, 4DT, 3VAC, 5MAT', 'OP', '12142025', '12282026');
const ias = (...memberPlans) => ({ success: true, payload: { member: {}, policies: [], memberPlans } });
const fields = { claim: { appointment_date: '2026-10-01' } };

it.each([['first', [THAI, LOCAL]], ['last', [LOCAL, THAI]]])('Thailand plan %s: the other plan is used everywhere', (_where, plans) => {
  const info = ias(...plans);
  expect(uniqueBenefitCandidates(plans).map((c) => c.type)).toEqual(['OP']);
  expect(memberPlanKey(info)).toEqual({ planId: '2180', revNo: '01' });
  expect(evaluate(fields, info)).toMatchObject({ outcome: 'MEMBER_VERIFIED', checks: { hard: { coverageActive: true } } });
  expect(buildPayload({ extractedFields: fields, iasMemberInfoResponse: info, lines: [{ subtotal: 1 }] }).Items[0].PlanId).toBe('2180');
});

it('only a Thailand plan: the case stops for a person, with no override', () => {
  const result = evaluate(fields, ias(THAI));
  expect(result).toMatchObject({ outcome: 'MEMBER_REVIEW_REQUIRED', reasonCode: 'THAILAND_PLAN_ONLY', issues: [{ item: 'member:thailand_plan' }] });
  expect(overrideCheck('MEMBER_REVIEW_REQUIRED', { memberVerifyResult: result })).toMatchObject({ allowed: false, reason: expect.stringContaining('only a Thailand zone plan') });
  expect(catalog().checks.find((c) => c.code === 'THAILAND_PLAN_ONLY')).toMatchObject({ effect: 'stops', reviewerCan: [] });
});

it('no plan at all in IAS is not a Thailand finding (as before)', () => {
  expect(evaluate(fields, ias()).outcome).toBe('MEMBER_VERIFIED');
});
