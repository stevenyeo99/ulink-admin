const fs = require('fs');
const os = require('os');
const path = require('path');
const sharp = require('sharp');
const config = require('../../config');
const logger = require('../../utils/logger');
const { transcribePage } = require('./llmClient');
const { renderForOcr } = require('./rasterize');
const { isPhotoPage } = require('./pageDates');

const CRITICAL_PHOTO_PROMPT = fs.readFileSync(path.join(__dirname, 'prompts', 'read-critical-photo.md'), 'utf8');
const HEADING = 'Critical fields read independently from the photo:';
const MAX_SIDE = 2000;
const MAX_FIELDS = 12;
const DOCUMENTS = new Set(['medical_record', 'invoice', 'medical_book_cover']);
const FIELDS = new Set(['medical_date', 'invoice_date', 'doctor_note', 'follow_up', 'patient_name', 'doctor_name']);
const criticalPhotoOn = () => config.claimRecognition.criticalPhotoReading === true;

function parseCriticalPhoto(answer) {
  let parsed;
  try {
    parsed = JSON.parse(String(answer).trim().replace(/^\x60\x60\x60(?:json)?\s*|\s*\x60\x60\x60$/g, ''));
  } catch {
    return null;
  }
  if (!Array.isArray(parsed?.fields)) return null;
  // Only a clearly read, explicitly located value is supplemental evidence.
  // Unreadable/absent fields remain with the current reader and review rules.
  return parsed.fields.filter((f) => DOCUMENTS.has(f?.document) && FIELDS.has(f?.field)
    && f.sure === true && typeof f.raw === 'string' && f.raw.trim() && f.raw.length <= 600
    && typeof f.where === 'string' && f.where.trim() && f.where.length <= 140
    && !/\[\?\]|\?|\b(?:unclear|illegible|unknown)\b/i.test(f.raw)
    && !(f.document === 'invoice' && ['medical_date', 'doctor_note', 'follow_up'].includes(f.field))
    && !(f.document === 'medical_book_cover' && !['patient_name', 'doctor_name'].includes(f.field))
    && !(f.document !== 'invoice' && f.field === 'invoice_date'))
    .slice(0, MAX_FIELDS).map(({ document, field, raw, where }) => ({
      document, field, raw: raw.trim(), where: where.trim(),
    }));
}

// One bounded optional vision pass, with the photo's own evidence only.
// A failed or non-JSON reading is never a reason to fail the original job.
async function readCriticalPhoto(page, turned) {
  if (!criticalPhotoOn()) return null;
  let tempDir;
  try {
    if (!(await isPhotoPage(page))) return null;
    tempDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'critical-photo-'));
    const rendered = await renderForOcr(page, tempDir);
    const rotation = turned?.direction === 'left' ? 270 : turned?.direction === 'right' ? 90 : 0;
    const image = await sharp(rendered).trim({ threshold: 30 }).rotate(rotation)
      .resize({ width: MAX_SIDE, height: MAX_SIDE, fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 88 }).toBuffer();
    const result = parseCriticalPhoto(await transcribePage({ imageBuffer: image, instruction: CRITICAL_PHOTO_PROMPT }));
    if (result === null) logger.warn('Critical photo reading returned an invalid answer; original reading retained');
    return result ?? false;
  } catch {
    logger.warn('Critical photo reading failed; original reading retained');
    return false;
  } finally {
    if (tempDir) await fs.promises.rm(tempDir, { recursive: true, force: true }).catch(() => undefined);
  }
}

const criticalReading = (name, fields) => [
  `${name} ${HEADING}`,
  ...fields.map(({ document, field, raw, where }) => `- ${document} / ${field} at ${JSON.stringify(where)}: ${JSON.stringify(raw)}`),
].join('\n');

const isCriticalReading = (reading) => typeof reading === 'string' && reading.split('\n', 1)[0].endsWith(`] ${HEADING}`);
const criticalReadings = (readings = []) => criticalPhotoOn() && Array.isArray(readings) ? readings.filter(isCriticalReading) : [];
const withoutCriticalReadings = (readings = []) => readings.filter((r) => !isCriticalReading(r));
const readingLabel = (reading) => reading.split('\n', 1)[0].slice(0, -(HEADING.length + 1));
// An email can contain two files with the same name. Do not hand either one's supplemental evidence
// to the extractor under an ambiguous label; the old reading is still available as before.
function safeCriticalReadings(readings, chunks) {
  const counts = new Map();
  for (const chunk of chunks) {
    const label = /^\[.*? - page \d+\]/.exec(chunk)?.[0];
    if (label) counts.set(label, (counts.get(label) || 0) + 1);
  }
  const unique = criticalReadings(readings);
  return unique.filter((reading) => counts.get(readingLabel(reading)) === 1
    && unique.filter((r) => readingLabel(r) === readingLabel(reading)).length === 1);
}
const criticalReadingsForPages = (readings, pagesText) => criticalReadings(readings).filter((reading) =>
  pagesText.split('\n').some((line) => line === readingLabel(reading)));
const noteReadings = (readings, chunks) => safeCriticalReadings(readings, chunks).map((reading) => {
  const [heading, ...lines] = reading.split('\n');
  const note = lines.filter((line) => /^- medical_record \/ (?:doctor_note|follow_up|medical_date) at /.test(line));
  return note.length ? [heading, ...note].join('\n') : null;
}).filter(Boolean);
const withCriticalReadings = (chunks, readings) => {
  const extra = noteReadings(readings, chunks);
  return extra.length ? [...chunks, ...extra] : chunks;
};

const CRITICAL_GUIDANCE = 'Critical photo readings are independent observations of the named document and region. Use them only for the listed date, note or name fields, only when they belong to that same physical document and visit. A conflicting reading is uncertainty, never permission to copy another document or silently force agreement. Keep other fields, document inventory, invoice counts and financial values based on the original readings. Do not use a follow-up or invoice date as the medical visit date. Do not infer a diagnosis or follow-up period from an unreadable note.';

module.exports = { readCriticalPhoto, parseCriticalPhoto, criticalPhotoOn, criticalReading, criticalReadings, withoutCriticalReadings, safeCriticalReadings, criticalReadingsForPages, noteReadings, withCriticalReadings, CRITICAL_PHOTO_PROMPT, CRITICAL_GUIDANCE };
