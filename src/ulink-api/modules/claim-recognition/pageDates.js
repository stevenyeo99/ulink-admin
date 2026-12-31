const fs = require('fs');
const os = require('os');
const path = require('path');
const { promisify } = require('util');
const { execFile } = require('child_process');
const sharp = require('sharp');
const logger = require('../../utils/logger');
const { lastReadSettings } = require('../settings/settings');
const { transcribePage } = require('./llmClient');
const { renderForOcr } = require('./rasterize');

const execFileAsync = promisify(execFile);

// The dates on a photo page, read a second time from the full-size photo (PROD/OCR phase 2, 2026-12-29). The page reader
// sees a phone photo at about a third of its width, and handwritten dates are lost there: on 27 real medical pages it
// read 10 dates right; the full-size photo with this one question gave 18. Only pages that hold a photo or a scan; the
// typed form pages are skipped. Setting readDatesFromPhotos. Any failure: null, and the page goes on as before.
const PAGE_DATES_PROMPT = fs.readFileSync(path.join(__dirname, 'prompts', 'read-page-dates.md'), 'utf8');
const TIMEOUT_MS = 60000;
const MAX_SIDE_PX = 2000; // the size tested; a phone photo inside a claim PDF is about 1500 × 2000
const MIN_PHOTO_SIDE_PX = 500; // smaller pictures are logos and signatures
const MAX_DATES = 20;

const pageDatesOn = () => lastReadSettings().readDatesFromPhotos;

// `pdfimages -list` → whether the page holds a picture the size of a photo (columns: page num type width height …).
const hasPhoto = (listing) => listing.split('\n').map((line) => line.trim().split(/\s+/))
  .some(([, , type, width, height]) => type === 'image' && Math.min(Number(width), Number(height)) >= MIN_PHOTO_SIDE_PX);

async function isPhotoPage(page) {
  if (!page.pdfPath) return true; // an image attachment
  const n = String(page.pageNumber);
  const { stdout } = await execFileAsync('pdfimages', ['-list', '-f', n, '-l', n, page.pdfPath], { timeout: TIMEOUT_MS });
  return hasPhoto(stdout);
}

// Burmese digits as 0-9, so a date in either reads the same.
const latinDigits = (text) => text.replace(/[\u1040-\u1049]/g, (digit) => String(digit.charCodeAt(0) - 0x1040));
const KINDS = ['visit', 'follow_up', 'print'];

// The AI's answer → [{ raw, kind, where, sure }], or null when it is not the JSON asked for. It answers with the list alone at times.
function parseDates(answer) {
  let parsed;
  try {
    parsed = JSON.parse(answer.replace(/^```(?:json)?|```$/gm, ''));
  } catch {
    return null;
  }
  const list = Array.isArray(parsed) ? parsed : parsed?.dates;
  if (!Array.isArray(list)) return null;
  const clean = (value) => (typeof value === 'string' ? latinDigits(value).replace(/["\s]+/g, ' ').trim().slice(0, 80) : '');
  return list.map((d) => ({ raw: clean(d?.raw), kind: KINDS.includes(d?.kind) ? d.kind : 'other', where: clean(d?.where), sure: d?.sure !== false }))
    .filter((d) => /\d/.test(d.raw)).slice(0, MAX_DATES);
}

/** page: { pageNumber, filePath, pdfPath? } → [{ raw, kind, where, sure }] ([]: no date on it), null: not a photo page or the setting is off, or false: the reading failed. */
async function readPageDates(page) {
  if (!pageDatesOn()) return null;
  const tempDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'page-dates-'));
  try {
    if (!(await isPhotoPage(page))) return null;
    const rendered = await renderForOcr(page, tempDir, TIMEOUT_MS);
    // The white page around the photo is cut off, so the photo keeps its own size.
    const imageBuffer = await sharp(rendered).trim({ threshold: 30 })
      .resize({ width: MAX_SIDE_PX, height: MAX_SIDE_PX, fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 88 }).toBuffer();
    const dates = parseDates(await transcribePage({ imageBuffer, instruction: PAGE_DATES_PROMPT }));
    if (!dates) logger.warn(`Page ${page.pageNumber}: the dates on the photo were not read (answer not in the form asked for).`);
    return dates ?? false;
  } catch (error) {
    logger.warn(`Dates on the photo of page ${page.pageNumber} not read: ${(error.stderr || '').toString().trim() || error.message}`);
    return false;
  } finally {
    await fs.promises.rm(tempDir, { recursive: true, force: true }).catch(() => undefined);
  }
}

// The extra reading the extraction gets (service.js pushPage), and the same text read back for the check below.
const HEADING = 'Dates on this page, read from the full-size photo:';
const datesReading = (name, dates) => [
  `${name} ${HEADING}`,
  ...(dates.length ? dates.map((d) => `- "${d.raw}" (${[d.kind, d.sure ? null : 'not sure', d.where].filter(Boolean).join(', ')})`) : ['none']),
].join('\n');

/** The extra readings → Map of page label ("claim.pdf - page 2") → [{ raw, kind }]. Two files of one name share a label: their dates together. */
function datesByPage(extraReadings) {
  const found = new Map();
  for (const reading of extraReadings) {
    const [first, ...lines] = reading.split('\n');
    if (first.startsWith('[') && first.endsWith(`] ${HEADING}`)) {
      const page = first.slice(1, -(HEADING.length + 2));
      const dates = lines.map((line) => /^- "([^"]*)" \((\w+)/.exec(line)).filter(Boolean).map(([, raw, kind]) => ({ raw, kind }));
      found.set(page, [...(found.get(page) || []), ...dates]);
    }
  }
  return found;
}

// A date as written → { day, month, year } as text, or null. Day first ("22/8/26", "25th MAY 2026"), month first with its
// name ("May 25, 2026") or year first; other text around it (a time) is ignored. No year ("22-8"): year null. ? stays.
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const MONTH = `(${MONTHS.join('|')})[a-z]*`;
const FORMS = [
  [/(?<![\d?])(\d{4})[./-]([\d?]{1,2})[./-]([\d?]{1,2})(?![\d?])/, ([, year, month, day]) => ({ day, month, year })],
  [new RegExp(`(?<![\\d?.])([\\d?]{1,2})(?:st|nd|rd|th)?[\\s./-]*${MONTH}(?:[\\s.,/-]*([\\d?]{4}|[\\d?]{2})(?![\\d?:]))?`, 'i'), ([, day, month, year]) => ({ day, month, year })],
  [new RegExp(`\\b${MONTH}[\\s.]*([\\d?]{1,2})(?:st|nd|rd|th)?[\\s,]+([\\d?]{4})(?![\\d?])`, 'i'), ([, month, day, year]) => ({ day, month, year })],
  [/(?<![\d?./-])([\d?]{1,2})\s*[./-]\s*([\d?]{1,2})(?:\s*[./-]\s*([\d?]{4}|[\d?]{2})(?![\d?]))?(?!\s*[./-]\s*[\d?]|[\d?])/, ([, day, month, year]) => ({ day, month, year })],
];
function dateParts(raw) {
  const text = latinDigits(String(raw ?? ''));
  for (const [form, parts] of FORMS) {
    const match = form.exec(text);
    if (match) {
      const { day, month, year } = parts(match);
      const named = MONTHS.indexOf(month.slice(0, 3).toLowerCase()) + 1;
      return { day: day.padStart(2, '0'), month: (named ? String(named) : month).padStart(2, '0'), year: year ?? null };
    }
  }
  return null;
}

// A period ("22.8.26 - 24.8.26") is its two dates; anything else is one date.
function datesOf(raw) {
  const ends = String(raw ?? '').split(/\s+(?:[-–]|to)\s+/i).map(dateParts).filter(Boolean);
  return ends.length > 1 ? ends : [dateParts(raw)].filter(Boolean);
}

/** A date as written (a period: its first day) → YYYY-MM-DD; null when it is not one full, real date. */
function toIsoDate(raw) {
  const [{ day, month, year } = {}] = datesOf(raw);
  if (!year) return null;
  const iso = `${year.length === 2 ? `20${year}` : year}-${month}-${day}`;
  const time = Date.parse(`${iso}T00:00:00Z`);
  return !Number.isNaN(time) && new Date(time).toISOString().startsWith(iso) ? iso : null;
}

// Whether a date as written can be this date: every part that was read agrees (a ? or a missing year agrees with any).
function canBe(raw, iso) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return false; // a saved date can be any text ("25 May")
  const [year, month, day] = iso.split('-');
  const agrees = (read, value) => [...read].every((character, i) => character === '?' || character === value[i]);
  return datesOf(raw).some((parts) => agrees(parts.day, day) && agrees(parts.month, month)
    && (!parts.year || agrees(parts.year, year.slice(-parts.year.length))));
}

/**
 * The medical record date the AI saved, against the dates on the record's own page. The AI can change a year to match the
 * claim form's visit date ("29.9.76" saved as 2026-09-29), which would hide a record of another visit.
 * written: that page's dates (datesByPage). → the reason a person must look at the date, or null: the date is on the page
 * (the next appointment does not count).
 */
function recordDateDoubt(date, written) {
  if (written.some((d) => d.kind !== 'follow_up' && canBe(d.raw, date))) return null;
  return written.length
    ? `The photo reads ${written.slice(0, 5).map((d) => `"${d.raw}"${d.kind === 'follow_up' ? ' (next appointment)' : ''}`).join(', ')}, not ${date}: look at the date on the page.`
    : `No date was found on the photo, but ${date} was saved: look at the page.`;
}

// The dates of a page that can be this date, as written, or null. The next appointment does not count.
function datesLike(date, written = []) {
  const same = written.filter((d) => d.kind !== 'follow_up' && canBe(d.raw, date)).map((d) => `"${d.raw}"`);
  return same.length ? [...new Set(same)].join(', ') : null;
}

module.exports = { readPageDates, pageDatesOn, datesReading, datesByPage, datesLike, recordDateDoubt, toIsoDate, parseDates, hasPhoto, isPhotoPage, PAGE_DATES_PROMPT };
