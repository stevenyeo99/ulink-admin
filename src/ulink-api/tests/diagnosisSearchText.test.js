// The AI names the ICD-10 codes itself first (owner, 2026-12-30); only codes in the IAS list are offered to the pick, with
// the list's description. None in the list, or none that fits: the search by meaning, as before.
// 2026-10-01 (case 42214c2a): that search uses the illness text alone — drug names in the treatment text drowned the
// symptoms and the pick fell back to R69. The AI pick still sees both.
jest.mock('../modules/icd10/lookup', () => ({ findCandidates: jest.fn(), findByCode: jest.fn() }));
jest.mock('../modules/claim-recognition/llmClient', () => ({ synthesizeJson: jest.fn() }));

const { findCandidates, findByCode } = require('../modules/icd10/lookup');
const { synthesizeJson } = require('../modules/claim-recognition/llmClient');
const { pickDiagnosis } = require('../modules/ias-claim-preparation/diagnosisPicker');

const fullText = 'Diagnosis/illness: Coughing dizziness\nTreatment: Im b12 Ampoxin Para Ketotifenpresco';
const TABLE = { R42: 'Dizziness and giddiness', R05: 'Cough' };
const DIZZY = { diagCode: 'R42', diagDesc: TABLE.R42, confidence: 0.8, reason: 'dizziness' };
const NO_FIT = { diagCode: null, diagDesc: null, confidence: 0.1, reason: 'none fits' };

beforeEach(() => {
  jest.resetAllMocks();
  findCandidates.mockResolvedValue([{ diagCode: 'R42', diagDesc: TABLE.R42, similarity: 0.67 }]);
  findByCode.mockImplementation(async (code) => (TABLE[code] ? { diagCode: code, diagDesc: TABLE[code] } : null));
});

describe("the AI's own codes", () => {
  it('in the list: the pick is among them, by the list\'s description, with no search', async () => {
    synthesizeJson.mockResolvedValueOnce({ codes: [' r42 ', 'R05', 'Z99.99'] }).mockResolvedValueOnce(DIZZY);
    const result = await pickDiagnosis(fullText, { searchText: 'Coughing dizziness' });
    expect(result).toMatchObject({ pick: { diagCode: 'R42' }, defaulted: false, suggested: true });
    expect(result.candidates.map((c) => c.diagCode)).toEqual(['R42', 'R05']);
    expect(synthesizeJson.mock.calls[1][0].userText).toContain('- R42: Dizziness and giddiness');
    expect(findCandidates).not.toHaveBeenCalled();
  });

  it.each([
    ['none in the list', () => synthesizeJson.mockResolvedValueOnce({ codes: ['Z99.99'] })],
    ['none named', () => synthesizeJson.mockResolvedValueOnce({ codes: [] })],
    ['none that fits the text', () => synthesizeJson.mockResolvedValueOnce({ codes: ['R05'] }).mockResolvedValueOnce(NO_FIT)],
    ['the call failed', () => synthesizeJson.mockRejectedValueOnce(new Error('LM Studio timeout'))],
  ])('%s: the search by meaning is used', async (_name, answer) => {
    answer();
    synthesizeJson.mockResolvedValueOnce(DIZZY);
    const result = await pickDiagnosis(fullText, { searchText: 'Coughing dizziness' });
    expect(findCandidates).toHaveBeenCalledWith('Coughing dizziness', { topK: 5 });
    expect(result).toMatchObject({ pick: { diagCode: 'R42' }, defaulted: false });
    expect(result.suggested).toBeUndefined();
  });
});

it('the default code R69 is no diagnosis, however sure the AI is of it', async () => {
  findCandidates.mockResolvedValue([{ diagCode: 'R69', diagDesc: 'Unknown', similarity: 0.6 }]);
  synthesizeJson.mockResolvedValueOnce({ codes: [] }).mockResolvedValueOnce({ diagCode: 'R69', diagDesc: 'Unknown', confidence: 0.95, reason: 'unspecified' });
  expect(await pickDiagnosis('illness')).toMatchObject({ pick: { diagCode: 'R69' }, defaulted: true });
});

describe('the search text', () => {
  beforeEach(() => synthesizeJson.mockImplementation(async ({ jsonSchema }) => (jsonSchema.properties.codes ? { codes: [] } : DIZZY)));

  it('is the illness text alone; the pick still sees the treatment', async () => {
    await pickDiagnosis(fullText, { searchText: 'Coughing dizziness' });
    expect(findCandidates).toHaveBeenCalledWith('Coughing dizziness', { topK: 5 });
    expect(synthesizeJson.mock.calls[1][0].userText).toContain('Im b12 Ampoxin');
  });

  it('is the full text when there is no illness text', async () => {
    await pickDiagnosis(fullText, { searchText: null });
    await pickDiagnosis(fullText);
    expect(findCandidates.mock.calls.map(([text]) => text)).toEqual([fullText, fullText]);
  });
});
