// STP settings: one form, one Save (2026-09-29). The whole form is checked first — every problem named — and
// saved all or nothing; the never-STP list is the complete list (codes left out are removed).

jest.mock('../db/models', () => ({
  sequelize: { transaction: (fn) => fn('tx') },
  StpRule: { findAll: jest.fn(), update: jest.fn() },
  StpBlockedDiagnosis: { findAll: jest.fn(), create: jest.fn() },
  StpBlockedBenefit: { findAll: jest.fn().mockResolvedValue([]), create: jest.fn() },
  Setting: { findAll: jest.fn().mockResolvedValue([]), upsert: jest.fn() },
}));

const { StpRule, StpBlockedDiagnosis, Setting } = require('../db/models');
const { validateStpForm, saveStpSettings } = require('../controllers/stp-settings/stpSettingsController');

const rules = [
  { id: 'r1', caseSource: 'EMAIL', benefitType: 'OP', currency: 'MMK', stpAllowed: true, amountLimit: '50000' },
  { id: 'r2', caseSource: 'API', benefitType: 'IP', currency: 'MMK', stpAllowed: false, amountLimit: null },
];

beforeEach(() => jest.clearAllMocks());

describe('validateStpForm', () => {
  it('accepts a valid form and normalises the codes', () => {
    const { errors, form } = validateStpForm({
      rules: [{ id: 'r1', stpAllowed: true, amountLimit: 60000 }],
      blockedDiagnoses: [{ codePrefix: ' r69 ', note: 'Not found' }, { codePrefix: 'C50', note: '' }],
      switches: { stpBlockOnReviewPoints: true },
    }, rules);
    expect(errors).toEqual([]);
    expect(form).toEqual({
      rules: [{ id: 'r1', stpAllowed: true, amountLimit: 60000 }],
      blockedDiagnoses: [{ codePrefix: 'R69', note: 'Not found' }, { codePrefix: 'C50', note: null }],
      blockedBenefits: null,
      switches: { stpBlockOnReviewPoints: true },
    });
  });

  it('names every problem at once', () => {
    const { errors } = validateStpForm({
      rules: [{ id: 'r1', stpAllowed: true, amountLimit: null }, { id: 'r2', stpAllowed: false, amountLimit: -5 }, { id: 'nope', stpAllowed: true, amountLimit: 1 }],
      blockedDiagnoses: [{ codePrefix: 'C50' }, { codePrefix: 'c50' }, { codePrefix: '9X' }],
      switches: { somethingElse: true, stpBlockOnReviewPoints: 'yes' },
    }, rules);
    expect(errors).toEqual([
      'Email · OP: set a max amount to allow STP.',
      'API · IP: max amount must be a number of 0 or more, or empty.',
      'Unknown STP rule nope.',
      'C50 is on the list twice.',
      '"9X" is not an ICD-10 code or the start of one (e.g. C or C50).',
      'Unknown switch somethingElse.',
      'stpBlockOnReviewPoints must be on or off.',
    ]);
  });
  // SYSTEM_4 phase A: the source switches and the missing-documents switch are on/off; the threshold is a share 0–1.
  it('checks each setting by its own type', () => {
    const ok = validateStpForm({ switches: { emailCasesEnabled: false, stpBlockOnReviewPoints: false, aiConfidenceThreshold: 0.7 } }, rules);
    expect(ok.errors).toEqual([]);
    expect(ok.form.switches).toEqual({ emailCasesEnabled: false, stpBlockOnReviewPoints: false, aiConfidenceThreshold: 0.7 });

    const { errors } = validateStpForm({ switches: { apiCasesEnabled: 0, aiConfidenceThreshold: 70 } }, rules);
    expect(errors).toEqual(['apiCasesEnabled must be on or off.', 'aiConfidenceThreshold must be a percentage from 0 to 100.']);
    expect(validateStpForm({ switches: { aiConfidenceThreshold: true } }, rules).errors).toHaveLength(1);
  });

  // API policy filter: a list of policy reference numbers; empty = every policy.
  it('checks the policy list', () => {
    expect(validateStpForm({ switches: { apiPolicyMode: 'include', apiPolicyRefNos: [] } }, rules).errors).toEqual([]);
    expect(validateStpForm({ switches: { apiPolicyMode: 'exclude' } }, rules).errors).toEqual([]);
    expect(validateStpForm({ switches: { apiPolicyMode: 'only' } }, rules).errors).toEqual(['apiPolicyMode must be one of all, include, exclude.']);
    expect(validateStpForm({ switches: { apiPolicyMode: 'include', apiPolicyRefNos: ['POL-A', 'POL-B'] } }, rules).errors).toEqual([]);
    expect(validateStpForm({ switches: { emailPolicyMode: 'exclude', emailPolicyRefNos: ['AYA/YGN/AYH/26000002'] } }, rules).errors).toEqual([]);
    expect(validateStpForm({ switches: { emailPolicyRefNos: ['AYA/YGN/AYH/26000002'] } }, rules).errors).toEqual(['emailPolicyRefNos must be saved with emailPolicyMode.']);
    expect(validateStpForm({ switches: { apiPolicyMode: 'include', apiPolicyRefNos: 'POL-A' } }, rules).errors).toEqual(['apiPolicyRefNos must be a list of non-empty values.']);
    expect(validateStpForm({ switches: { apiPolicyMode: 'include', apiPolicyRefNos: ['POL-A', ' '] } }, rules).errors).toEqual(['apiPolicyRefNos must be a list of non-empty values.']);
    expect(validateStpForm({ switches: { apiPolicyMode: 'include', apiPolicyRefNos: ['POL-A', ' pol-a'] } }, rules).errors).toEqual(['apiPolicyRefNos has a value twice.']);
    expect(validateStpForm({ switches: { apiPolicyRefNos: ['POL-A'] } }, rules).errors).toEqual(['apiPolicyRefNos must be saved with apiPolicyMode.']);
  });
});

describe('saveStpSettings', () => {
  const res = () => ({ status: jest.fn().mockReturnThis(), json: jest.fn() });
  const req = (body) => ({ body, user: { username: 'admin' } });

  it('saves nothing when any part is invalid', async () => {
    StpRule.findAll.mockResolvedValue(rules);
    const r = res();
    await saveStpSettings(req({ rules: [{ id: 'r1', stpAllowed: true, amountLimit: 70000 }], blockedDiagnoses: [{ codePrefix: '??' }] }), r);
    expect(r.status).toHaveBeenCalledWith(400);
    expect(StpRule.update).not.toHaveBeenCalled();
    expect(StpBlockedDiagnosis.create).not.toHaveBeenCalled();
  });

  it('saves the rules, makes the never-STP list match the form, and sets the switches — in one transaction', async () => {
    StpRule.findAll.mockResolvedValue(rules);
    const removed = { codePrefix: 'O', note: null, destroy: jest.fn() };
    const kept = { codePrefix: 'R69', note: 'Not found', update: jest.fn() };
    StpBlockedDiagnosis.findAll.mockResolvedValue([removed, kept]);

    await saveStpSettings(req({
      rules: [{ id: 'r1', stpAllowed: true, amountLimit: 70000 }],
      blockedDiagnoses: [{ codePrefix: 'R69', note: 'Not found' }, { codePrefix: 'C50', note: 'Breast cancer' }],
      switches: { stpBlockOnReviewPoints: true },
    }), res());

    expect(StpRule.update).toHaveBeenCalledWith({ stpAllowed: true, amountLimit: 70000 }, { where: { id: 'r1' }, transaction: 'tx' });
    expect(removed.destroy).toHaveBeenCalledWith({ transaction: 'tx' });
    expect(kept.update).not.toHaveBeenCalled();
    expect(StpBlockedDiagnosis.create).toHaveBeenCalledWith({ codePrefix: 'C50', note: 'Breast cancer' }, { transaction: 'tx' });
    expect(Setting.upsert).toHaveBeenCalledWith({ key: 'stpBlockOnReviewPoints', value: true, updatedBy: 'admin' }, { transaction: 'tx' });
  });

  // The System settings page sends its switches only: the never-STP list is left as it is (an empty list would clear it).
  it('leaves the never-STP list alone when the form has none', async () => {
    StpRule.findAll.mockResolvedValue(rules);
    const stored = { codePrefix: 'R69', note: null, destroy: jest.fn() };
    StpBlockedDiagnosis.findAll.mockResolvedValue([stored]);
    await saveStpSettings(req({ switches: { stpBlockOnReviewPoints: false } }), res());
    expect(stored.destroy).not.toHaveBeenCalled();
    expect(Setting.upsert).toHaveBeenCalledWith({ key: 'stpBlockOnReviewPoints', value: false, updatedBy: 'admin' }, { transaction: 'tx' });

    // null means left out too; a value that is not a list is refused, never read as an empty list.
    await saveStpSettings(req({ blockedDiagnoses: null, switches: { stpBlockOnReviewPoints: false } }), res());
    expect(stored.destroy).not.toHaveBeenCalled();
    const r = res();
    await saveStpSettings(req({ blockedDiagnoses: 'C50', switches: {} }), r);
    expect(r.status).toHaveBeenCalledWith(400);
    expect(stored.destroy).not.toHaveBeenCalled();
  });

  it('refuses a save with nothing in it', async () => {
    const r = res();
    await saveStpSettings(req({}), r);
    expect(r.status).toHaveBeenCalledWith(400);
    expect(Setting.upsert).not.toHaveBeenCalled();
  });
});

it('checks the never-STP benefit heads like the diagnosis list', () => {
  const { errors, form } = validateStpForm({ blockedBenefits: [{ benefitType: ' op ', benefitHead: 'vacc', note: 'Vaccination' }, { benefitType: 'OP', benefitHead: 'VACC' }, { benefitType: 'OP', benefitHead: '' }] }, rules);
  expect(form.blockedBenefits).toEqual([{ benefitType: 'OP', benefitHead: 'VACC', note: 'Vaccination' }]);
  expect(errors).toEqual(['OP/VACC is on the list twice.', '"OP/" is not an IAS benefit type and head (e.g. OP and VACC).']);
  expect(validateStpForm({}, rules).form.blockedBenefits).toBeNull();
});
