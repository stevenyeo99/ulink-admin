// api-claim-recognition: reads the case documents named by api-material-download's output with
// the email flow's own readStoredPages + extractFields (same prompts, same post-processing), under
// the ayas_member_claim route, without a route decision. The OCR/LLM functions are mocked here —
// what matters is that the API job hands them the same kind of input the email job does.

// pushPage: the real one (a page's chunk, and its Burmese OCR apart) — it has no I/O.
jest.mock('../modules/claim-recognition/service', () => ({
  readStoredPages: jest.fn(),
  readReplyPages: jest.fn(),
  memberCheckPassed: jest.fn(async () => true),
  keepDecided: jest.fn((_previous, fields) => ({ ...fields, kept: true })),
  extractFields: jest.fn(),
  pushPage: (chunks, extraReadings, label, page) => {
    chunks.push(`[${label} - page ${page.pageNumber}]\n${page.text}`);
    if (page.ocr) extraReadings.push(`[${label} - page ${page.pageNumber}]\n${page.ocr}`);
  },
}));
jest.mock('../storage', () => ({ getStorageAdapter: () => ({ get: jest.fn(async (ref) => Buffer.from(`bytes of ${ref}`)) }) }));
jest.mock('../db/models', () => ({
  ClaimRoute: { findOne: jest.fn() },
  CaseDocument: { findAll: jest.fn() },
  EmailAttachment: { findAll: jest.fn() },
}));

const { readStoredPages, readReplyPages, extractFields } = require('../modules/claim-recognition/service');
const { ClaimRoute, CaseDocument, EmailAttachment } = require('../db/models');
const { job } = require('../modules/api-claim-recognition/service');

const route = { routeKey: 'ayas_member_claim', extractionSchema: { type: 'object' } };
const caseRecord = { id: 'case-1' };
const input = { 'api-material-download': { scanId: 'API-T2', fileCount: 2, documents: [{ barcodeId: 'B1', documentIds: ['d1', 'd2'] }] } };
const docs = [
  { id: 'd1', barcodeId: 'B1', originalFilename: 'page-000.jpg', storageRef: 'api/API-T2/B1/page-000.jpg' },
  { id: 'd2', barcodeId: 'B1', originalFilename: 'page-001.jpg', storageRef: 'api/API-T2/B1/page-001.jpg' },
];

beforeEach(() => {
  jest.clearAllMocks();
  ClaimRoute.findOne.mockResolvedValue(route);
  CaseDocument.findAll.mockImplementation(async ({ where }) => (where.origin === 'UPLOAD' ? [] : docs)); // no case-page uploads
  readStoredPages.mockImplementation(async (_storage, { filename }) => [{ pageNumber: 1, text: `text of ${filename}` }]);
});

it('receives api-material-download output (+ replies once there are any), and runs again after a reply or a case-page upload', () => {
  expect(job).toMatchObject({
    inputStatus: ['API_MATERIALS_DOWNLOADED', 'API_REPLY_RECEIVED', 'API_UPLOAD_RECEIVED'],
    inputs: ['api-material-download'],
    optionalInputs: ['api-reply-intake', 'api-claim-recognition', 'api-document-checking'],
  });
});

it('reads every case-page upload (stored, no barcode yet) after the console images', async () => {
  extractFields.mockResolvedValue({ extractedFields: {}, schemaValidationError: null });
  CaseDocument.findAll.mockImplementation(async ({ where }) => (where.origin === 'UPLOAD'
    ? [{ id: 'u1', barcodeId: null, originalFilename: 'UPLOAD-T2-20261019T031900.pdf', storageRef: 'api/T2/upload/u.pdf' }]
    : docs));

  await job.process({ caseRecord, input });

  expect(CaseDocument.findAll.mock.calls[1][0].where).toEqual({ caseId: 'case-1', origin: 'UPLOAD' });
  expect(extractFields.mock.calls[0][0][2]).toBe('[upload/UPLOAD-T2-20261019T031900.pdf - page 1]\ntext of UPLOAD-T2-20261019T031900.pdf');
});

it('reads every reply attachment together with the console images', async () => {
  extractFields.mockResolvedValue({ extractedFields: {}, schemaValidationError: null });
  EmailAttachment.findAll.mockResolvedValue([{ id: 'a1', originalFilename: 'report.pdf', storageRef: 'mail/report.pdf' }]);

  await job.process({ caseRecord, input: { ...input, 'api-reply-intake': { attachmentIds: ['a1'] } } });

  expect(EmailAttachment.findAll.mock.calls[0][0].where).toEqual({ id: ['a1'] });
  const [transcripts] = extractFields.mock.calls[0];
  expect(transcripts).toEqual([
    '[B1/page-000.jpg - page 1]\ntext of page-000.jpg',
    '[B1/page-001.jpg - page 1]\ntext of page-001.jpg',
    '[reply-1/report.pdf - page 1]\ntext of report.pdf',
  ]);
});

it('has no page cap: a long claim goes on to the extraction (the size check is the one limit)', async () => {
  extractFields.mockResolvedValue({ extractedFields: {}, schemaValidationError: null });
  readStoredPages.mockResolvedValue(Array.from({ length: 31 }, (_, i) => ({ pageNumber: i + 1, text: 'x' })));
  const result = await job.process({ caseRecord, input });
  expect(extractFields.mock.calls[0][0]).toHaveLength(62);
  expect(result).toMatchObject({ nextStatus: 'API_RECOGNIZED', output: { pageCount: 62 } });
});

it("reads every document with the email flow's OCR and extracts with the ayas_member_claim route", async () => {
  extractFields.mockResolvedValue({ extractedFields: { claimant_name: 'X' }, schemaValidationError: null });

  const result = await job.process({ caseRecord, input });

  expect(CaseDocument.findAll.mock.calls[0][0].where).toEqual({ caseId: 'case-1', id: ['d1', 'd2'] });
  expect(readStoredPages.mock.calls.map(([, file, options]) => [file.storageRef, file.filename, file.label, options.reuse])).toEqual([
    ['api/API-T2/B1/page-000.jpg', 'page-000.jpg', 'd1', false], // a first reading never reuses saved pages
    ['api/API-T2/B1/page-001.jpg', 'page-001.jpg', 'd2', false],
  ]);
  const transcripts = ['[B1/page-000.jpg - page 1]\ntext of page-000.jpg', '[B1/page-001.jpg - page 1]\ntext of page-001.jpg'];
  expect(extractFields).toHaveBeenCalledWith(transcripts, route, []); // no Burmese OCR on these pages
  expect(result).toEqual({
    nextStatus: 'API_RECOGNIZED',
    message: expect.any(String),
    output: {
      recognizedType: 'ayas_member_claim', extractedFields: { claimant_name: 'X' }, pageCount: 2, transcripts,
    },
  });
});

it('sends the case to manual review when the extraction does not fit the schema', async () => {
  extractFields.mockResolvedValue({ extractedFields: null, schemaValidationError: 'data must have required property claimant_name' });
  const result = await job.process({ caseRecord, input });
  expect(result).toMatchObject({ nextStatus: 'API_MANUAL_REVIEW', output: { reasonCode: 'SCHEMA_VALIDATION_FAILED' } });
});

it('fails (retried next run) when the route is missing or a document is gone', async () => {
  ClaimRoute.findOne.mockResolvedValueOnce(null);
  await expect(job.process({ caseRecord, input })).rejects.toThrow(/ayas_member_claim is missing/);

  CaseDocument.findAll.mockResolvedValueOnce([docs[0]]);
  await expect(job.process({ caseRecord, input })).rejects.toThrow(/Expected 2 case documents, found 1/);
  expect(extractFields).not.toHaveBeenCalled();
});

// SYSTEM_4 E4-27: text too long for the model's context goes to a person — never an extraction with pages cut off.
it('sends documents too long for the AI to manual review, with the size', async () => {
  const { DocumentsTooLongError } = require('../modules/claim-recognition/llmClient');
  extractFields.mockRejectedValue(new DocumentsTooLongError(31000, 24976));
  const result = await job.process({ caseRecord, input });
  expect(result).toMatchObject({
    nextStatus: 'API_MANUAL_REVIEW',
    output: { reasonCode: 'DOCUMENTS_TOO_LONG', pageCount: 2, estimatedTokens: 31000, message: 'Documents too long for the AI: about 31,000 tokens, limit 24,976. A person reads them.' },
  });
});

describe('a reply or an upload on a case already read', () => {
  const previous = { extractedFields: { corrections: [{ item: 'x' }] }, transcripts: ['[B1/page-000.jpg - page 1]\nold 1', '[B1/page-001.jpg - page 1]\nold 2'] };
  const check = { checklist: [{ code: 'NO_MEDICAL_REPORT', passed: false }] };
  const again = { ...input, 'api-claim-recognition': previous, 'api-document-checking': { documentCheckResult: check } };
  const upload = { id: 'u1', barcodeId: null, originalFilename: 'UPLOAD.pdf', storageRef: 'u.pdf' };
  beforeEach(() => CaseDocument.findAll.mockImplementation(async ({ where }) => (where.origin === 'UPLOAD' ? [upload] : docs)));

  it('reads only the new document and adds it to the last reading', async () => {
    readReplyPages.mockResolvedValue({ extractedFields: { merged: true }, nextCheck: 'documents', message: '1 new page(s)' });
    const result = await job.process({ caseRecord, input: again });
    expect(readStoredPages.mock.calls.map((c) => c[1].filename)).toEqual(['UPLOAD.pdf']);
    expect(readReplyPages.mock.calls[0][0]).toMatchObject({ previous: previous.extractedFields, documentCheckResult: check, newChunks: ['[upload/UPLOAD.pdf - page 1]\ntext of UPLOAD.pdf'] });
    expect(extractFields).not.toHaveBeenCalled();
    expect(result).toMatchObject({ nextStatus: 'API_READY_FOR_DOCUMENT_CHECKING', output: { extractedFields: { merged: true }, pageCount: 3 } });
    expect(result.output.transcripts.slice(0, 2)).toEqual(previous.transcripts);
    readReplyPages.mockResolvedValue({ extractedFields: {}, nextCheck: 'member', message: '' });
    expect((await job.process({ caseRecord, input: again })).nextStatus).toBe('API_RECOGNIZED');
  });

  it('a page that cannot be placed: the whole claim is read, reusing the saved pages', async () => {
    readReplyPages.mockResolvedValue(null);
    extractFields.mockResolvedValue({ extractedFields: { full: true }, schemaValidationError: null });
    const result = await job.process({ caseRecord, input: again });
    expect(extractFields.mock.calls[0][0]).toHaveLength(3);
    expect(readStoredPages.mock.calls.at(-1)[2]).toEqual({ reuse: true });
    expect(result).toMatchObject({ nextStatus: 'API_RECOGNIZED', output: { extractedFields: { full: true, kept: true } } });
  });
});

it('keeps previous clinical photo evidence available for a follow-up after a new upload, when enabled', async () => {
  const config = require('../config');
  const { criticalReading } = require('../modules/claim-recognition/criticalPhotoReading');
  const original = config.claimRecognition.criticalPhotoReading;
  config.claimRecognition.criticalPhotoReading = true;
  try {
    const oldChunks = ['[B1/page-000.jpg - page 1]\nold medical note', '[B1/page-001.jpg - page 1]\nold claim'];
    const note = criticalReading('[B1/page-000.jpg - page 1]', [{ document: 'medical_record', field: 'follow_up', raw: 'Repeat CBC after 1 week', where: 'plan' }]);
    const upload = { id: 'u1', barcodeId: null, originalFilename: 'LAB.pdf', storageRef: 'lab.pdf' };
    CaseDocument.findAll.mockImplementation(async ({ where }) => (where.origin === 'UPLOAD' ? [upload] : docs));
    readReplyPages.mockResolvedValue({ extractedFields: { merged: true }, nextCheck: 'documents', message: '1 new page(s)' });
    const result = await job.process({ caseRecord, input: { ...input,
      'api-claim-recognition': { extractedFields: {}, transcripts: oldChunks, criticalReadings: [note] },
      'api-document-checking': { documentCheckResult: {} },
    } });
    expect(readReplyPages.mock.calls[0][0].allExtra).toEqual([note]);
    expect(result.output.criticalReadings).toEqual([note]);
    expect(result.output.transcripts.slice(0, 2)).toEqual(oldChunks);
  } finally {
    config.claimRecognition.criticalPhotoReading = original;
  }
});
