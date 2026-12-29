// A person's override of the document check stops counting once the documents are checked again: a claim whose new check
// failed must not go to IAS as complete (code review, 2026-12-29).

jest.mock('../db/models', () => ({
  ApiCaseStep: { findOne: jest.fn(async () => ({ output: { from: 'API_CLAIM_SUSPENDED' } })) },
  CaseEvent: {
    findAll: jest.fn(async () => [{ reasonCode: 'MANUAL_OVERRIDE', prevStatus: 'API_CLAIM_SUSPENDED', createdAt: '2026-12-02T00:00:00Z', message: 'x' }]),
    findOne: jest.fn(),
  },
}));

const { ApiCaseStep, CaseEvent } = require('../db/models');
const { loadInputs } = require('../modules/api-pipeline/runApiJob');

const load = () => loadInputs('case-1', [], ['case-override']);

it('counts until the next document check, then no more', async () => {
  CaseEvent.findOne.mockResolvedValue({ createdAt: '2026-12-01T00:00:00Z' });
  expect(await load()).toEqual({ 'case-override': { from: 'API_CLAIM_SUSPENDED' } });
  CaseEvent.findOne.mockResolvedValue({ createdAt: '2026-12-03T00:00:00Z' });
  expect(await load()).toEqual({});
});

it('a member check override is not touched by a document check', async () => {
  ApiCaseStep.findOne.mockResolvedValueOnce({ output: { from: 'API_MEMBER_REVIEW_REQUIRED' } });
  CaseEvent.findOne.mockResolvedValue({ createdAt: '2026-12-03T00:00:00Z' });
  expect(await load()).toEqual({ 'case-override': { from: 'API_MEMBER_REVIEW_REQUIRED' } });
});
