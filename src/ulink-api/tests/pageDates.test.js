// The dates on a photo page, read a second time from the full-size photo (PROD/OCR phase 2): only photo pages, only with
// the setting on; a failure leaves the page as before; a saved medical record date that is not on the photo is unsure.
jest.mock('child_process', () => ({ execFile: jest.fn() }));
jest.mock('../modules/claim-recognition/rasterize', () => ({ preparePageImages: jest.fn(), renderForOcr: jest.fn() }));
jest.mock('../modules/claim-recognition/sidewaysPage', () => ({ turnedReading: jest.fn(async () => null), ORIENTATION_PROMPT: 'which way up' }));
jest.mock('../modules/claim-recognition/doctorFollowUp', () => ({ readDoctorFollowUp: jest.fn(async (fields) => fields) }));
jest.mock('../modules/ai-feedback/memory', () => ({ pastCorrectionNotes: jest.fn(async () => ({ block: null, learnedFrom: [] })) }));
jest.mock('../modules/claim-recognition/llmClient', () => ({ transcribePage: jest.fn(), synthesizeJson: jest.fn(), DocumentsTooLongError: class extends Error {} }));
jest.mock('../modules/settings/settings', () => {
  const actual = jest.requireActual('../modules/settings/settings');
  return { ...actual, lastReadSettings: jest.fn() };
});

const fs = require('fs');
const os = require('os');
const path = require('path');
const sharp = require('sharp');
const { execFile } = require('child_process');
const { DEFAULTS, lastReadSettings } = require('../modules/settings/settings');
const { renderForOcr } = require('../modules/claim-recognition/rasterize');
const { transcribePage, synthesizeJson } = require('../modules/claim-recognition/llmClient');
const { readPageDates, datesReading, datesByPage, recordDateDoubt, toIsoDate, parseDates } = require('../modules/claim-recognition/pageDates');
const { extractFields, pushPage } = require('../modules/claim-recognition/service');
const { evaluateDocumentChecks, fieldsReadCheck, forCasePage } = require('../modules/document-checking/checklist');
const { personDecides, unsurePassedPoints } = require('../modules/document-checking/holdForReview');
const { applyCorrection } = require('../modules/ai-feedback/corrections');
const { keepDecided } = require('../modules/claim-recognition/replyMerge');
const { withConfirmedValues } = require('../modules/ai-feedback/confirmations');

const LIST = 'page   num  type   width height color comp bpc  enc interp  object ID\n------------------\n';
const PHOTO = `${LIST}   4     0 image    1500  2000  rgb     3   8  jpeg   no        12  0   300   300  500K 5%\n`;
const LOGO = `${LIST}   1     0 image     220   220  rgb     3   8  jpeg   no        12  0   300   300  20K 5%\n   1     1 smask    1200  1200  gray    1   8  image  no        12  0   300   300  2K 5%\n`;
const pictures = (listing) => execFile.mockImplementation((cmd, args, options, callback) => callback(null, { stdout: listing }));
const page = { pageNumber: 4, filePath: 'x.jpg', pdfPath: '/tmp/x.pdf' };
const photo = path.join(os.tmpdir(), `page-dates-test-${process.pid}.png`);

beforeAll(() => sharp({ create: { width: 60, height: 80, channels: 3, background: 'gray' } }).png().toFile(photo));
afterAll(() => fs.promises.rm(photo, { force: true }));
beforeEach(() => {
  jest.clearAllMocks();
  lastReadSettings.mockReturnValue({ ...DEFAULTS, readDatesFromPhotos: true });
  renderForOcr.mockResolvedValue(photo);
});

it('reads the dates of a photo page; skips a typed page, and every page while the setting is off (the default)', async () => {
  transcribePage.mockResolvedValue('```json\n{"dates":[{"raw":"11.9.26","where":"left margin","kind":"visit","sure":true}]}\n```');
  pictures(PHOTO);
  expect(await readPageDates(page)).toEqual([{ raw: '11.9.26', kind: 'visit', where: 'left margin', sure: true }]);
  expect(await readPageDates({ pageNumber: 1, filePath: 'photo.jpg' })).toHaveLength(1); // an image attachment

  transcribePage.mockClear();
  pictures(LOGO);
  expect(await readPageDates(page)).toBeNull();
  pictures(PHOTO);
  lastReadSettings.mockReturnValue(DEFAULTS);
  expect(await readPageDates(page)).toBeNull();
  expect(transcribePage).not.toHaveBeenCalled();
});

it('a failed call or an answer in another form gives false (read again after a reply), never an error', async () => {
  pictures(PHOTO);
  transcribePage.mockRejectedValueOnce(new Error('AI down')).mockResolvedValueOnce('I see no dates.');
  expect(await readPageDates(page)).toBe(false);
  expect(await readPageDates(page)).toBe(false);
  expect(parseDates('[{"raw":"5.8.26"},{"raw":null},{"raw":"none"}]')).toEqual([{ raw: '5.8.26', kind: 'other', where: '', sure: true }]);
  expect(parseDates('{"dates":[{"raw":"၂၂/၈/၂၆","kind":"visit","sure":false}]}')).toEqual([{ raw: '22/8/26', kind: 'visit', where: '', sure: false }]);
});

it('turns a date as written into YYYY-MM-DD, day first, and never guesses', () => {
  expect(['22/8/26', '5-8-26', '25 MAY 2026', '21AUG 2026', '25/4/2023', '2026-08-05'].map(toIsoDate))
    .toEqual(['2026-08-22', '2026-08-05', '2026-05-25', '2026-08-21', '2023-04-25', '2026-08-05']);
  expect(['25/05/2026 10:32 AM', 'May 25, 2026', '25th May 2026', '25/5/26.', '25 May 10:30'].map(toIsoDate)).toEqual([...Array(4).fill('2026-05-25'), null]);
  expect(['22.8.26 - 24.8.26', '22 Aug 2026 to 24 Aug 2026', '22 - 8 - 26'].map(toIsoDate)).toEqual(Array(3).fill('2026-08-22'));
  expect(['22.8.26 - 24.8.26', '23.8.26'].map((raw) => recordDateDoubt('2026-08-24', [{ raw, kind: 'visit' }]) === null)).toEqual([true, false]);
  expect(recordDateDoubt('25 May', [{ raw: '25/5/26', kind: 'visit' }])).toContain('not 25 May'); // a saved date can be any text
  expect(['22-8', '1?.9.26', '31.2.26', '10.8.OCT.2020', '0-7-21', '40/20/24', null].map(toIsoDate)).toEqual(Array(7).fill(null));
});

it('the saved date must be on the photo of its page: only the parts that were read count, and not the next appointment', () => {
  const extra = [
    datesReading('[a.pdf - page 4]', [{ raw: '29.9.76', kind: 'visit', where: 'top', sure: false }]), datesReading('[a.pdf - page 5]', []),
    datesReading('[a.pdf - page 4]', [{ raw: '1.2.26', kind: 'follow_up', where: '', sure: true }]), '[a.pdf - page 6] Burmese OCR text:\nx',
  ];
  expect(extra[0]).toContain('- "29.9.76" (visit, not sure, top)');
  expect([...datesByPage(extra)]).toEqual([['a.pdf - page 4', [{ raw: '29.9.76', kind: 'visit' }, { raw: '1.2.26', kind: 'follow_up' }]], ['a.pdf - page 5', []]]);

  const doubt = (...raws) => recordDateDoubt('2026-09-29', raws.map((raw) => ({ raw, kind: 'visit' })));
  expect(doubt('29.9.76')).toContain('The photo reads "29.9.76", not 2026-09-29');
  expect(doubt()).toContain('No date was found on the photo');
  expect(doubt('10.8.OCT.2020')).not.toBeNull(); // no readable date: a person looks
  expect(['29.9.26', '29-9', '2?/9/26', '29 SEP 2026 10:32 AM', '29.9.2?'].map((raw) => doubt(raw))).toEqual(Array(5).fill(null));
  expect(['28-9', '2?/8/26', '29.9.1?'].map((raw) => doubt(raw))).not.toContain(null);
  expect(recordDateDoubt('2026-09-29', [{ raw: '22.9.26', kind: 'visit' }, { raw: '29.9.26', kind: 'follow_up' }])).toContain('"29.9.26" (next appointment)');
});

describe('extractFields', () => {
  const route = { extractionSchema: { type: 'object' } };
  const read = async (record, dates, documentList = [], evidencePage = 'a.pdf - page 4') => {
    synthesizeJson.mockResolvedValueOnce({
      medical_record: { present: true, legible: true, presence_confidence: 0.9, ...record }, document_list: documentList,
      field_evidence: evidencePage ? [{ field: 'medical_record.date', confidence: 0.9, reason: 'note', page: evidencePage }] : [],
    });
    const chunks = [];
    const extra = [];
    pushPage(chunks, extra, 'a.pdf', { pageNumber: 4, text: 'Medical Record Photos\n29.9.76', turned: null, ocr: null, dates });
    const { extractedFields } = await extractFields(chunks, route, extra);
    return extractedFields;
  };
  const evidence = (fields) => fields.field_evidence.find((e) => e.field === 'medical_record.date');

  it('gives the AI the dates from the photo, and marks a changed year unsure', async () => {
    const fields = await read({ date: '2026-09-29' }, [{ raw: '29.9.76', kind: 'visit', where: '' }]);
    expect(synthesizeJson.mock.calls[0][0].userText).toContain('Dates on this page, read from the full-size photo:\n- "29.9.76" (visit, not sure)');
    expect(evidence(fields)).toEqual({ field: 'medical_record.date', page: 'a.pdf - page 4', confidence: 0, reason: expect.stringContaining('"29.9.76"'), photo: expect.stringContaining('"29.9.76"') });
    expect(evidence(await read({ date: '2026-09-29' }, [{ raw: '29.9.26', kind: 'visit', where: '' }])).confidence).toBe(0.9);
    expect(evidence(await read({ date: '2026-09-29' }, null)).confidence).toBe(0.9);
  });

  it('without a page from the AI, uses the medical pages it dated that day, else every medical page', async () => {
    const list = [{ kind: 'consultation_note', page: 'a.pdf - page 4', date: '2026-09-29' }];
    expect(evidence(await read({ date: '2026-09-29' }, [{ raw: '29.9.76', kind: 'visit', where: '' }], list, null)).confidence).toBe(0);
    // No page dated that day: any medical page.
    list[0].date = null;
    expect(evidence(await read({ date: '2026-09-29' }, [{ raw: '29.9.76', kind: 'visit', where: '' }], list, null)).confidence).toBe(0);
    // The AI's label with its brackets; a medical page with no photo reading (it can hold the date): no doubt.
    list[0].page = '[a.pdf - page 4]';
    expect(evidence(await read({ date: '2026-09-29' }, [{ raw: '29.9.76', kind: 'visit', where: '' }], list, null)).confidence).toBe(0);
    const typed = [...list, { kind: 'consultation_note', page: 'a.pdf - page 7', date: null }];
    expect(evidence(await read({ date: '2026-09-29' }, [{ raw: '29.9.76', kind: 'visit', where: '' }], typed, null))).toBeUndefined();
    expect(evidence(await read({ date: null }, [{ raw: '29.9.76', kind: 'visit', where: '' }], list, null))).toBeUndefined();
  });

  // Phase 3: a person decides on a doubtful date before the case goes on or the customer is asked.
  describe('a person decides', () => {
    const visit = (date) => ({ claimant: {}, policy: {}, medical: {}, bank: {}, claim: { appointment_date: date }, invoices: { items: [{ date, subtotal: 100 }] } });
    const check = (fields) => {
      const { checklist } = evaluateDocumentChecks(fields);
      return [...checklist, fieldsReadCheck(fields, checklist)];
    };
    const line = (checklist, code) => checklist.find((l) => l.code === code);
    // Only the lines this change is about: the fixture has no claim form.
    const hold = (checklist) => personDecides({ checklist });

    it('a year changed to match the form: one finding, on the value, and the case waits until a person sets or confirms it', async () => {
      const fields = { ...await read({ date: '2026-09-29' }, [{ raw: '29.9.76', kind: 'visit', where: '' }]), ...visit('2026-09-29') };
      const checklist = check(fields);
      expect(hold(checklist)).toBe(true);
      expect(unsurePassedPoints({ checklist: [line(checklist, 'FIELDS_READ')] })[0]).toContain('The photo reads "29.9.76", not 2026-09-29');
      expect(line(checklist, 'TREATMENT_DATE_INCONSISTENT')).toMatchObject({ passed: true, confidence: 1 });
      const option = { kind: 'value', item: 'medical_record.date', corrected: '2026-09-28', by: 'A', reason: 'read on the page' };
      expect(hold(check(applyCorrection(fields, option)))).toBe(false);
      expect(hold(check(withConfirmedValues(fields, [{ kind: 'confirm', item: 'medical_record.date', correctedValue: '2026-09-29', createdBy: 'A' }])))).toBe(false);
      // The date is on the photo: nothing to decide.
      expect(hold(check({ ...await read({ date: '2026-09-29' }, [{ raw: '29.9.26', kind: 'visit', where: '' }]), ...visit('2026-09-29') }))).toBe(false);
    });

    it('a check that is turned off does not hide the doubt', async () => {
      const fields = { ...await read({ date: '2026-09-29' }, [{ raw: '29.9.76', kind: 'visit', where: '' }]), ...visit('2026-09-28') };
      const off = new Map([['TREATMENT_DATE_INCONSISTENT', {}], ['INVOICE_DATE_INCONSISTENT', {}]]);
      const { checklist } = evaluateDocumentChecks(fields, off);
      expect(hold([...checklist, fieldsReadCheck(fields, checklist)])).toBe(true);
    });

    it("a value a person set keeps no doubt from a new reading of the same date", async () => {
      const again = { ...await read({ date: '2026-09-29' }, [{ raw: '29.9.76', kind: 'visit', where: '' }]), ...visit('2026-09-29') };
      const set = applyCorrection({ ...again, medical_record: { ...again.medical_record, date: '2026-09-23' } }, { kind: 'value', item: 'medical_record.date', corrected: '2026-09-29', by: 'A', reason: 'read on the page' });
      expect(hold(check(keepDecided(set, again)))).toBe(false);
    });

    it('a failed date check shows what the photo reads, once, doubtful or not', async () => {
      const sure = check({ ...await read({ date: '2026-09-04' }, [{ raw: '4 SEP 2026', kind: 'visit', where: '' }]), ...visit('2026-10-12') });
      expect(line(sure, 'TREATMENT_DATE_INCONSISTENT').note).toContain('The photo on a.pdf - page 4 reads "4 SEP 2026".');
      expect(line(sure, 'INVOICE_DATE_INCONSISTENT').note).not.toContain('The photo');
      const doubtful = check({ ...await read({ date: '2026-08-08' }, [{ raw: '8/4/26', kind: 'visit', where: '' }]), ...visit('2026-08-10') });
      expect(line(doubtful, 'TREATMENT_DATE_INCONSISTENT').note).toContain('The photo reads "8/4/26", not 2026-08-08');
      // Decided on the failed check: the value is not a second finding.
      expect(line(doubtful, 'FIELDS_READ').fields[0]).toMatchObject({ reportedBy: 'TREATMENT_DATE_INCONSISTENT', confidence: null });
      expect(hold(doubtful)).toBe(false);
    });

    it('another date on a medical page that matches the form and a voucher is shown, never saved', async () => {
      synthesizeJson.mockReset();
      const twoPages = async (kind, voucherDate = '2026-10-12', other = { raw: '12.10.26', kind: 'visit', where: '' }, corrected = null) => {
        synthesizeJson.mockResolvedValueOnce({
          ...visit('2026-10-12'), invoices: { items: [{ date: voucherDate, subtotal: 100 }] },
          medical_record: { present: true, legible: true, presence_confidence: 0.9, date: '2026-09-04' }, field_evidence: [],
          document_list: [{ kind: 'consultation_note', page: 'a.pdf - page 2', date: '2026-09-04' }, { kind, page: 'a.pdf - page 4', date: null }],
        });
        const chunks = [];
        const extra = [];
        pushPage(chunks, extra, 'a.pdf', { pageNumber: 2, text: 'x', turned: null, ocr: null, dates: [{ raw: '4 SEP 2026', kind: 'visit', where: '' }] });
        pushPage(chunks, extra, 'a.pdf', { pageNumber: 4, text: 'x', turned: null, ocr: null, dates: [other] });
        const { extractedFields: fields } = await extractFields(chunks, route, extra);
        expect(fields.medical_record.date).toBe('2026-09-04');
        return shown(corrected ? applyCorrection(fields, corrected) : fields);
      };
      const shown = (fields) => line(forCasePage({ checklist: check(fields) }, fields).checklist, 'TREATMENT_DATE_INCONSISTENT');
      const found = await twoPages('consultation_note');
      expect(found.note).toContain('reads "4 SEP 2026". The photo on a.pdf - page 4 also shows "12.10.26", which matches the claim form and a voucher (2026-10-12).');
      expect(found.pages).toContainEqual({ what: 'Matching date', page: 'a.pdf - page 4' });
      // On an invoice, with no voucher of that day, or the next appointment: not a candidate.
      for (const args of [['itemized_invoice'], ['consultation_note', '2026-10-11'], ['consultation_note', '2026-10-12', { raw: '12.10.26', kind: 'follow_up', where: '' }]]) {
        expect((await twoPages(...args)).note).not.toContain('also shows');
      }
      // A person corrected the claim date: the match with the old one is gone.
      const later = await twoPages('consultation_note', undefined, undefined, { kind: 'value', item: 'claim.appointment_date', corrected: '2026-10-05', by: 'A', reason: 'read on the form' });
      expect(later).toMatchObject({ passed: false, note: expect.not.stringContaining('also shows') });
      expect(later.pages ?? []).not.toContainEqual(expect.objectContaining({ what: 'Matching date' }));
    });

    it('no medical record, but a photo page shows the visit date: the finding names that page', async () => {
      synthesizeJson.mockReset();
      const photoPage = async (kind, raw, others = []) => {
        synthesizeJson.mockResolvedValueOnce({ ...visit('2026-08-22'), medical_record: { present: false }, field_evidence: [], document_list: [{ kind, page: 'a.pdf - page 4', date: null }, ...others] });
        const chunks = [];
        const extra = [];
        pushPage(chunks, extra, 'a.pdf', { pageNumber: 4, text: 'x', turned: null, ocr: null, dates: [{ raw, kind: 'visit', where: '' }] });
        return (await extractFields(chunks, route, extra)).extractedFields;
      };
      const fields = await photoPage('other', '22/8/26');
      const checklist = check(fields);
      expect(line(checklist, 'NO_MEDICAL_REPORT')).toMatchObject({ passed: false, note: expect.stringContaining('the photo on a.pdf - page 4 reads "22/8/26", the visit date') });
      expect(line(forCasePage({ checklist }, fields).checklist, 'NO_MEDICAL_REPORT').pages).toEqual([{ what: 'Medical record date', page: 'a.pdf - page 4' }]);
      // The record passes without a date: the case waits, and a person can say that the page is not the record.
      const dateless = { ...fields, medical_record: { present: true, legible: true, date: null } };
      expect(hold(check(dateless))).toBe(true);
      expect(hold(check(withConfirmedValues(dateless, [{ kind: 'confirm', item: 'medical_record.date', correctedValue: null, createdBy: 'A' }])))).toBe(false);
      // Another date, a voucher, or a vision claim with its eye test slip: nothing to look at.
      expect(evidence(await photoPage('other', '21/8/26'))).toBeUndefined();
      expect(evidence(await photoPage('voucher', '22/8/26'))).toBeUndefined();
      expect(evidence(await photoPage(undefined, '22/8/26'))).toBeUndefined(); // the AI did not list the page's kind
      expect(evidence(await photoPage('other', '22/8/26', [{ kind: 'eye_test_slip', page: 'a.pdf - page 5' }]))).toBeUndefined();
    });
  });

  it('the second look at the medical record gets the photo dates too, and its date is saved as YYYY-MM-DD', async () => {
    synthesizeJson.mockReset();
    synthesizeJson.mockResolvedValueOnce({ medical_record: { present: false }, field_evidence: [], document_list: [] })
      .mockResolvedValueOnce({ present: true, legible: true, date: '25/5/2026', presence_confidence: 0.9 });
    const chunks = [];
    const extra = [];
    pushPage(chunks, extra, 'a.pdf', { pageNumber: 4, text: 'Medical Record Photos', turned: null, ocr: null, dates: [{ raw: '25/5/2026', kind: 'visit', where: '' }] });
    const { extractedFields } = await extractFields(chunks, route, extra);
    expect(synthesizeJson.mock.calls[1][0].userText).toContain('- "25/5/2026" (visit, not sure)');
    expect(extractedFields.medical_record.date).toBe('2026-05-25');
  });
});

describe('optional critical photo evidence in the actual shared extraction entry point', () => {
  const config = require('../config');
  const { criticalReading } = require('../modules/claim-recognition/criticalPhotoReading');
  const { readDoctorFollowUp } = require('../modules/claim-recognition/doctorFollowUp');
  const { DocumentsTooLongError } = require('../modules/claim-recognition/llmClient');
  const previousSetting = config.claimRecognition.criticalPhotoReading;
  const label = '[synthetic.pdf - page 1]';
  const chunks = [label + '\nMedical record: unclear handwriting'];
  const critical = [
    { document: 'medical_record', field: 'medical_date', raw: '17.5.26', where: 'top' },
    { document: 'medical_record', field: 'doctor_note', raw: 'Cough; review after 1 week', where: 'clinical note' },
    { document: 'medical_record', field: 'patient_name', raw: 'Fictional Patient', where: 'patient label' },
    { document: 'medical_record', field: 'doctor_name', raw: 'Dr Fictional', where: 'named stamp' },
  ];
  const extra = [criticalReading(label, critical)];
  const result = { medical_record: { present: true, legible: true, presence_confidence: 0.9, date: '2026-05-17' }, field_evidence: [] };
  const route = { extractionSchema: { type: 'object', required: ['medical_record'] } };
  beforeEach(() => { config.claimRecognition.criticalPhotoReading = true; });
  afterEach(() => { config.claimRecognition.criticalPhotoReading = previousSetting; });

  it('passes new evidence only for the named source and clinical fields, including follow-up', async () => {
    synthesizeJson.mockResolvedValueOnce(result);
    const { extractedFields } = await extractFields(chunks, route, extra);
    expect(extractedFields.medical_record.date).toBe('2026-05-17');
    expect(synthesizeJson.mock.calls[0][0].userText).toContain('Critical fields read independently');
    expect(synthesizeJson.mock.calls[0][0].userText).toContain('Dr Fictional');
    expect(readDoctorFollowUp.mock.calls[0][1].join('\n')).toContain('review after 1 week');
    expect(readDoctorFollowUp.mock.calls[0][1].join('\n')).not.toContain('Fictional Patient');
  });

  it('falls back to the original extraction when added evidence makes the context too long', async () => {
    synthesizeJson.mockRejectedValueOnce(new DocumentsTooLongError()).mockResolvedValueOnce(result);
    const out = await extractFields(chunks, route, extra);
    expect(out.schemaValidationError).toBeNull();
    expect(synthesizeJson).toHaveBeenCalledTimes(2);
    expect(synthesizeJson.mock.calls[1][0].userText).not.toContain('Critical fields read independently');
    expect(readDoctorFollowUp.mock.calls[0][1]).toEqual(chunks);
  });

  it('falls back to the original extraction if the supplemented model returns invalid JSON', async () => {
    synthesizeJson.mockRejectedValueOnce(new SyntaxError('not JSON')).mockResolvedValueOnce(result);
    const out = await extractFields(chunks, route, extra);
    expect(out.schemaValidationError).toBeNull();
    expect(synthesizeJson).toHaveBeenCalledTimes(2);
    expect(synthesizeJson.mock.calls[1][0].userText).not.toContain('Critical fields read independently');
  });

  it('falls back to the original extraction if the supplemental answer fails the route schema', async () => {
    synthesizeJson.mockResolvedValueOnce({}).mockResolvedValueOnce(result);
    const out = await extractFields(chunks, route, extra);
    expect(out.schemaValidationError).toBeNull();
    expect(synthesizeJson).toHaveBeenCalledTimes(2);
    expect(synthesizeJson.mock.calls[1][0].userText).not.toContain('Critical fields read independently');
  });
});
