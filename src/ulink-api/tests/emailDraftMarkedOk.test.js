// The email draft on the review page leaves out the checklist items a person is marking OK, before the save
// (owner, 2026-12-15): the person sees the request as the customer will get it.
jest.mock('../db/models', () => ({}));
const { systemItems } = require('../modules/case-requests/emailDraft');
const { ISSUES } = require('../modules/document-checking/checklist');

const result = {
  passed: false,
  issues: [ISSUES.NO_MEDICAL_REPORT, ISSUES.DELEGATION_LETTER_REQUIRED, 'Please provide the missing email address.'],
};

it('leaves out an item marked OK, and a mandatory field marked OK', () => {
  expect(systemItems(result, [])).toEqual(result.issues);
  expect(systemItems(result, [], ['DELEGATION_LETTER_REQUIRED'])).toEqual([ISSUES.NO_MEDICAL_REPORT, 'Please provide the missing email address.']);
  expect(systemItems(result, [], ['MISSING_MANDATORY_FIELD:Email Address'])).toEqual([ISSUES.NO_MEDICAL_REPORT, ISSUES.DELEGATION_LETTER_REQUIRED]);
});

it('every item marked OK leaves nothing to ask for', () => {
  expect(systemItems(result, [], ['NO_MEDICAL_REPORT', 'DELEGATION_LETTER_REQUIRED', 'MISSING_MANDATORY_FIELD:Email Address'])).toEqual([]);
});
