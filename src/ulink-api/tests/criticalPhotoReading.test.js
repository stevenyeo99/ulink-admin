jest.mock('../modules/claim-recognition/llmClient', () => ({ transcribePage: jest.fn() }));
jest.mock('../modules/claim-recognition/rasterize', () => ({ renderForOcr: jest.fn() }));
jest.mock('../modules/claim-recognition/pageDates', () => ({ isPhotoPage: jest.fn() }));
const fs = require('fs');
const os = require('os');
const path = require('path');
const sharp = require('sharp');
const config = require('../config');
const { transcribePage } = require('../modules/claim-recognition/llmClient');
const { renderForOcr } = require('../modules/claim-recognition/rasterize');
const { isPhotoPage } = require('../modules/claim-recognition/pageDates');
const { parseCriticalPhoto, readCriticalPhoto, criticalReading, criticalReadings, withoutCriticalReadings, safeCriticalReadings, criticalReadingsForPages, withCriticalReadings } = require('../modules/claim-recognition/criticalPhotoReading');

const original = config.claimRecognition.criticalPhotoReading;
const field = { document: 'medical_record', field: 'medical_date', raw: '17.5.26', where: 'visit header', sure: true };
const input = (fields) => JSON.stringify({ fields });
beforeEach(() => { jest.clearAllMocks(); config.claimRecognition.criticalPhotoReading = true; });
afterEach(() => { config.claimRecognition.criticalPhotoReading = original; });

it('preserves literal evidence and ignores uncertainty, unrelated data and wrong document roles', () => {
  const result = parseCriticalPhoto(input([field,
    { ...field, raw: '1?.5.26' }, { ...field, sure: false }, { ...field, sure: undefined },
    { ...field, where: '' }, { ...field, document: 'invoice' },
    { ...field, field: 'doctor_note', document: 'medical_book_cover' },
    { ...field, field: 'patient_name', raw: 'Patient A' },
    { ...field, field: 'doctor_name', raw: 'Dr B' },
    { ...field, field: 'doctor_note', raw: 'Cough; CBC' },
    { ...field, field: 'follow_up', raw: 'Review after 1 week' },
  ]));
  expect(result.map((f) => f.raw)).toEqual(['17.5.26', 'Patient A', 'Dr B', 'Cough; CBC', 'Review after 1 week']);
  expect(parseCriticalPhoto('not JSON')).toBeNull();
  expect(parseCriticalPhoto(input([]))).toEqual([]);
});

it('skips all work when disabled, and skips a digital page', async () => {
  config.claimRecognition.criticalPhotoReading = false;
  expect(await readCriticalPhoto({})).toBeNull();
  expect(isPhotoPage).not.toHaveBeenCalled();
  config.claimRecognition.criticalPhotoReading = true;
  isPhotoPage.mockResolvedValue(false);
  expect(await readCriticalPhoto({})).toBeNull();
  expect(transcribePage).not.toHaveBeenCalled();
});

it('returns only the independently read fields; failure does not stop the original job', async () => {
  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'critical-test-'));
  try {
    const image = path.join(dir, 'page.png');
    await sharp({ create: { width: 20, height: 20, channels: 3, background: 'white' } })
      .composite([{ input: Buffer.from('<svg width="10" height="10"><rect width="10" height="10" fill="black"/></svg>'), left: 5, top: 5 }]).png().toFile(image);
    isPhotoPage.mockResolvedValue(true);
    renderForOcr.mockResolvedValue(image);
    transcribePage.mockResolvedValueOnce(input([field])).mockRejectedValueOnce(new Error('local model unavailable'));
    expect(await readCriticalPhoto({})).toEqual([{ document: field.document, field: field.field, raw: field.raw, where: field.where }]);
    expect(await readCriticalPhoto({})).toBe(false);
  } finally {
    await fs.promises.rm(dir, { recursive: true, force: true });
  }
});

it('keeps original transcripts separate and restricts medical fallback to its source pages', () => {
  const a = criticalReading('[a.pdf - page 1]', parseCriticalPhoto(input([field])));
  const b = criticalReading('[b.pdf - page 1]', parseCriticalPhoto(input([field])));
  const chunks = ['[a.pdf - page 1]\nOriginal'];
  const extra = ['other reading', a, b];
  expect(criticalReadings(extra)).toEqual([a, b]);
  expect(criticalReadingsForPages(extra, chunks.join('\n'))).toEqual([a]);
  expect(safeCriticalReadings(extra, chunks)).toEqual([a]);
  expect(safeCriticalReadings(extra, [...chunks, '[a.pdf - page 1]\\nAnother file'])).toEqual([]);
  expect(withCriticalReadings(chunks, extra)).toEqual([...chunks, a]);
  expect(withoutCriticalReadings(extra)).toEqual(['other reading']);
  config.claimRecognition.criticalPhotoReading = false;
  expect(withCriticalReadings(chunks, extra)).toBe(chunks);
});
