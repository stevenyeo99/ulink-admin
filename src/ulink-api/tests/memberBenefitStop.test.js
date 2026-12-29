// SYSTEM_5 member balance phase C: the member check stops for a person when the AI is unsure of a voucher's head
// (holdUnsureBenefit, both flows) — after member problems, before the balance is judged.
jest.mock('../modules/ias-claim-preparation/benefitPicker', () => ({ pickBenefit: jest.fn() }));
jest.mock('../modules/member-verification/iasClient', () => ({ getMemberClaimHistory: jest.fn(async () => ({ success: true, payload: { claims: [] } })), getMemberLimitBalance: jest.fn(), getMemberInfo: jest.fn(), getMemberPolicyEvents: jest.fn(async () => ({ success: true, payload: { memberEvents: [], policyEvents: [] } })) }));
jest.mock('../modules/member-verification/exclusionFlags', () => ({ checkExclusions: jest.fn(async () => null) }));
// No check switched off (AI checklist switches) — no database here.
jest.mock('../modules/ai-checklist/switches', () => ({ switchedOff: jest.fn(async () => new Map()), offNote: jest.fn() }));
jest.mock('../modules/claim-recognition/llmClient', () => ({ ...jest.requireActual('../modules/claim-recognition/llmClient'), synthesizeJson: jest.fn() }));
jest.mock('../modules/ias-claim-preparation/medicalTranslation', () => ({ toEnglishMedicalText: jest.fn(async (t) => ({ ...t, translation: null })) }));
// The switches as last read: holdUnsureBenefit per test.
let mockHold = true;
jest.mock('../modules/settings/settings', () => {
  const actual = jest.requireActual('../modules/settings/settings');
  return { ...actual, lastReadSettings: () => ({ ...actual.DEFAULTS, holdUnsureBenefit: mockHold }) };
});

const { pickBenefit } = require('../modules/ias-claim-preparation/benefitPicker');
const { getMemberLimitBalance, getMemberInfo } = require('../modules/member-verification/iasClient');
const { synthesizeJson } = require('../modules/claim-recognition/llmClient');
const { switchedOff } = require('../modules/ai-checklist/switches');
const { checkCase } = require('../modules/member-verification/service');
const sample = require('./fixtures/memberBalance/ias-balance-sample.json');

const info = {
  success: true,
  payload: {
    member: { MBR_REF_NO: 'M1', DOB: '01011990' },
    policies: [{ POCY_REF_NO: 'P1', EFF_DATE: '09012025' }],
    memberPlans: [{ EFF_DATE: '01012020', EXP_DATE: '01012030', plan: { PLAN_ID: '2311', REV_NO: '01' }, coverageLimits: [{ benefits: [{ benefit_type_code: 'IP', benefit_type_desc: 'Inpatient' }] }] }],
  },
};
const caseRecord = (items) => ({
  id: 'c1',
  extractedFields: {
    claim: { appointment_date: '2026-09-01', type_of_patient: 'Inpatient' },
    claimant: { claimant_nrc_passport: '12/ABC(N)1', claimant_dob: '1990-01-01' },
    invoices: { items },
  },
});
const voucher = (subtotal) => ({ subtotal, date: '2026-09-01', voucher_type: 'other' });

beforeEach(() => {
  jest.clearAllMocks();
  mockHold = true;
  getMemberInfo.mockResolvedValue(info);
  getMemberLimitBalance.mockResolvedValue(sample);
});

it('an unsure head stops at Choose the benefit, with the balance left unjudged', async () => {
  pickBenefit.mockResolvedValue({ pick: null, confidence: 0.2 });
  const { outcome, result } = await checkCase(caseRecord([voucher(99000000)]));
  expect(outcome).toBe('BENEFIT_REVIEW');
  expect(result).toMatchObject({ reasonCode: 'BENEFIT_UNSURE', reason: 'The AI was not sure of the benefit of voucher 1: a person chooses it.' });
  expect(result.balance.unsure).toEqual([0]);
});

it('with the switch off, the unsure voucher is checked at benefit type level and the balance decides', async () => {
  mockHold = false;
  pickBenefit.mockResolvedValue({ pick: null, confidence: 0.2 });
  const { outcome, result } = await checkCase(caseRecord([voucher(99000000)]));
  expect(outcome).toBe('MEMBER_REVIEW_REQUIRED');
  expect(result.reasonCode).toBe('BALANCE_NOT_ENOUGH');
});

it('a sure head goes straight to the balance', async () => {
  pickBenefit.mockResolvedValue({ pick: { benefitType: 'IP', benefitHead: 'SUR' }, confidence: 0.9 });
  expect((await checkCase(caseRecord([voucher(1000)]))).outcome).toBe('MEMBER_VERIFIED');
});

it('a member problem and a sure short voucher are raised together; the unsure voucher waits for its head', async () => {
  pickBenefit
    .mockResolvedValueOnce({ pick: { benefitType: 'IP', benefitHead: 'SUR' }, confidence: 0.9 })
    .mockResolvedValueOnce({ pick: null, confidence: 0.2 });
  const record = caseRecord([voucher(99000000), voucher(99000000)]);
  record.extractedFields.claimant.claimant_dob = '1980-01-01'; // a member problem: DOB differs from IAS
  const { outcome, result } = await checkCase(record);
  expect(outcome).toBe('MEMBER_REVIEW_REQUIRED');
  const balance = result.issues.find((i) => i.item === 'member:balance');
  expect(balance.coverKeys).toEqual(['1|IP|SUR|99000000']); // voucher 2 (unsure) left out
});

it('no benefit on the member plan to choose from: no stop', async () => {
  pickBenefit.mockResolvedValue({ pick: null, confidence: 0.2 });
  getMemberInfo.mockResolvedValue({ ...info, payload: { ...info.payload, memberPlans: [{ ...info.payload.memberPlans[0], coverageLimits: [] }] } });
  expect((await checkCase(caseRecord([voucher(1000)]))).outcome).not.toBe('BENEFIT_REVIEW');
});

// The claimant name against payload.member.MBR_LAST_NAME (owner, 2026-12-29), both flows.
describe('claimant name against the IAS member name', () => {
  const run = (claimant_name, MBR_LAST_NAME, more = {}, corrections = []) => {
    pickBenefit.mockResolvedValue({ pick: { benefitType: 'IP', benefitHead: 'SUR' }, confidence: 0.9 });
    getMemberInfo.mockResolvedValue({ ...info, payload: { ...info.payload, member: { ...info.payload.member, MBR_LAST_NAME } } });
    const record = caseRecord([voucher(1000)]);
    return checkCase({ ...record, extractedFields: { ...record.extractedFields, corrections, claimant: { ...record.extractedFields.claimant, claimant_name } }, ...more });
  };

  it.each([['Phyo Nyi Nyi Thant', 'PHYO NYI NYI THANT'], ['Mrs. Hsu Yee Mon', 'hsu yee mon']])('%s is %s: capitals and titles do not count, no AI call', async (form, ias) => {
    const { outcome, result } = await run(form, ias);
    expect(outcome).toBe('MEMBER_VERIFIED');
    expect(result.checks.hard.nameMatch).toBe(true);
    expect(synthesizeJson).not.toHaveBeenCalled();
  });

  it('another spelling goes to the AI once; the saved answer is used on the next run', async () => {
    synthesizeJson.mockResolvedValue({ consistent: true, confidence: 0.9, reason: 'spelling' });
    const first = await run('Mg Kaung Nyan Lynn', 'Kaung Nyan Linn');
    expect(first.outcome).toBe('MEMBER_VERIFIED');
    await run('Mg Kaung Nyan Lynn', 'Kaung Nyan Linn', { memberVerifyResult: first.result });
    expect(synthesizeJson).toHaveBeenCalledTimes(1);
  });

  it.each([['another name', { consistent: false, confidence: 0.95, reason: 'different' }], ['an unsure answer', { consistent: true, confidence: 0.3, reason: '?' }]])('%s stops the case for a person, who can mark it OK', async (_, answer) => {
    synthesizeJson.mockResolvedValue(answer);
    const { outcome, result } = await run('Mg Kaung Nyan Lynn', 'Zay Yar Tun');
    expect(outcome).toBe('MEMBER_REVIEW_REQUIRED');
    expect(result.issues).toEqual([{ item: 'member:name', reasonCode: 'MEMBER_DETAILS_MISMATCH', reason: 'Claimant name "Mg Kaung Nyan Lynn" on the claim form differs from the IAS member name "Zay Yar Tun".' }]);
    expect(result.checks.hard.nameMatch).toBe(false);
    // The next run uses the saved answer: a later "same" never lets the case go on without a person.
    synthesizeJson.mockResolvedValue({ consistent: true, confidence: 0.9, reason: 'same' });
    expect((await run('Mg Kaung Nyan Lynn', 'Zay Yar Tun', { memberVerifyResult: result })).outcome).toBe('MEMBER_REVIEW_REQUIRED');
    expect(synthesizeJson).toHaveBeenCalledTimes(1);
    const ok = { kind: 'verdict', item: 'member:name', corrected: true, covers: result.issues[0].reason, by: 'reviewer', reason: "A child's claim" };
    expect((await run('Mg Kaung Nyan Lynn', 'Zay Yar Tun', { memberVerifyResult: result }, [ok])).outcome).toBe('MEMBER_VERIFIED');
  });

  it('a missing name, or the check switched off: not compared', async () => {
    expect((await run(null, 'Zay Yar Tun')).result.checks.hard.nameMatch).toBeNull();
    expect((await run('Zay Yar Tun', '*')).outcome).toBe('MEMBER_VERIFIED');
    switchedOff.mockResolvedValueOnce(new Map([['member:name', {}]]));
    const off = await run('Mg Kaung Nyan Lynn', 'Zay Yar Tun');
    expect(off.outcome).toBe('MEMBER_VERIFIED');
    expect(off.result.checks.hard).not.toHaveProperty('nameMatch');
    expect(synthesizeJson).not.toHaveBeenCalled();
  });
});

it('an API case IAS finds no member for under the form NRC is asked again with the claim list mbrRefNo, only then', async () => {
  pickBenefit.mockResolvedValue({ pick: { benefitType: 'IP', benefitHead: 'SUR' }, confidence: 0.9 });
  getMemberInfo.mockResolvedValueOnce({ success: false, error: 'No record found' });
  const { outcome, result } = await checkCase({ ...caseRecord([voucher(1000)]), memberRefNo: '12/ABC(N)2' });
  expect(getMemberInfo.mock.calls.map(([r]) => r.memberNrc)).toEqual(['12/ABC(N)1', '12/ABC(N)2']);
  // The member was found by mbrRefNo, but the form's NRC differs: a person checks it (member:ref_no, UAT 17/11).
  expect(outcome).toBe('MEMBER_REVIEW_REQUIRED');
  expect(result.issues.map((i) => i.item)).toEqual(['member:ref_no']);
  expect(result.issues[0].reason).toBe("The claim form NRC 12/ABC(N)1 is not the member of the IAS claim (12/ABC(N)2). IAS has no member under the form's NRC, so the member was checked by 12/ABC(N)2.");

  getMemberInfo.mockClear(); // found under the form NRC: no second call, and a different mbrRefNo is another member's claim
  const other = await checkCase({ ...caseRecord([voucher(1000)]), memberRefNo: '12/ABC(N)2' });
  expect(getMemberInfo).toHaveBeenCalledTimes(1);
  expect(other.result.issues[0].reason).toContain("The documents may be another member's");
  // Found under the form NRC with IAS's own reference number = mbrRefNo: the right member, however IAS writes the NRC.
  getMemberInfo.mockResolvedValueOnce({ ...info, payload: { ...info.payload, member: { ...info.payload.member, MBR_REF_NO: '12/ABC(N)2' } } });
  expect((await checkCase({ ...caseRecord([voucher(1000)]), memberRefNo: '12/ABC(N)2' })).outcome).toBe('MEMBER_VERIFIED');

  // The found member's own reference number, written with other case and spaces: no finding.
  expect((await checkCase({ ...caseRecord([voucher(1000)]), memberRefNo: ' m 1' })).outcome).toBe('MEMBER_VERIFIED');

  getMemberInfo.mockClear().mockResolvedValueOnce({ success: false, error: 'No record found' }); // no mbrRefNo: no second call
  expect((await checkCase(caseRecord([voucher(1000)]))).result.reasonCode).toBe('MEMBER_NOT_FOUND');
  expect(getMemberInfo).toHaveBeenCalledTimes(1);
});
