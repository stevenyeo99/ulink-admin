const fs = require('fs');
const path = require('path');
const { sequelize, Case, CaseEvent } = require('../../db/models');
const config = require('../../config');
const { getClaimStatus, downloadFile } = require('./iasClaimStatusClient');
const { datePathSegments } = require('../shared/datePathSegments');
const { queueDedupedTask } = require('../shared/emailTaskQueue');
const { buildAssessmentSummary, assessmentSummaryText } = require('../assessment-summary/summary');
const { overridesFromEvents } = require('../case-override/override');

const BLOCK_NAME = 'ias-claim-stp';

// The one status this codebase's real sample data confirms carries a downloadable
// settlement report (see docs/imp/day1/IAS/ias_get_claim_status_response.json — the one row
// with a non-empty FILENAME/PATH also has this status). Confirmed explicitly, not guessed:
// requiring BOTH the status and non-empty filename/path, stricter than "any row with a
// filename".
const READY_STATUS = 'CL_STATUS_FC';

async function logEvent(transaction, { caseId, prevStatus = null, newStatus, message = null, rawRef = null }) {
  await CaseEvent.create({ caseId, blockName: BLOCK_NAME, prevStatus, newStatus, message, rawRef }, { transaction });
}

// One-off format this endpoint alone wants ("01162026_00:00") — not added to
// shared/iasDates.js since nothing else in this codebase uses this exact suffixed shape.
function buildFromDatetime(now) {
  const mm = String(now.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(now.getUTCDate()).padStart(2, '0');
  const yyyy = String(now.getUTCFullYear());
  return `${mm}${dd}${yyyy}_00:00`;
}

// A row's CRT_DATETIME ("01162026_14:06") as sortable text (year first); '' when IAS sends another shape.
const crtKey = (row) => String(row?.CRT_DATETIME ?? '').replace(/^(\d{4})(\d{4})_(\d{2}:\d{2})$|^.*$/s, (m, day, year, time) => (day ? `${year}${day}_${time}` : ''));

// Pure — no I/O. The settlement report row of the claim as it stands now, or null. A person can set an approved claim
// back to pending in IAS (CL_STATUS_PV) and decide again, and IAS keeps the old rows (claim 2605110018, 2026-12-22):
// the latest row must be READY_STATUS, and only a report made since the last other status counts. A new decision whose
// report IAS has not made yet waits; the old report is never used. Rows of the same minute keep IAS's order; IAS can
// list the report before the READY_STATUS row without a file (the sample named above), so the file is looked for in
// all the rows of the last decision, not in the last row only. A time that cannot be read: IAS's order for all rows.
function findReadyReport(results) {
  if (!Array.isArray(results)) return null;
  const rows = results.every(crtKey) ? [...results].sort((a, b) => crtKey(a).localeCompare(crtKey(b))) : results;
  const lastOpen = rows.findLastIndex((row) => row?.SCMA_OID_CL_STATUS !== READY_STATUS);
  return rows.slice(lastOpen + 1).findLast((row) => /^CSR/i.test(row?.FILENAME ?? '') && row?.PATH) ?? null;
}

/**
 * Real IAS call (getClaimStatus), no persistence, no download — safe to call from the dev
 * preview endpoint. Returns { ready: false } if no report row exists yet, or
 * { ready: true, filename, filepath } once one does.
 */
async function checkClaimStatus(caseRecord) {
  const now = new Date();
  const response = await getClaimStatus({ claimNo: caseRecord.claimNo, fromDatetime: buildFromDatetime(now) });
  const report = findReadyReport(response?.payload?.results);

  if (!report) return { caseId: caseRecord.id, ready: false };
  return { caseId: caseRecord.id, ready: true, filename: report.FILENAME, filepath: report.PATH };
}

function csrDestination({ now, claimNo, filename }) {
  return `${datePathSegments(now)}/${claimNo}/CSR/${filename}`;
}

// Deliberately a small dedicated write here, same reasoning as console-upload's
// writeToConsoleRoot: this root (CSR_UPLOAD_ROOT) is unrelated to STORAGE_ROOT/
// CONSOLE_UPLOAD_ROOT, not worth parametrizing the shared local-disk adapter for.
async function writeToCsrRoot(key, bytes) {
  const root = path.isAbsolute(config.csrUpload.root) ? config.csrUpload.root : path.resolve(process.cwd(), config.csrUpload.root);
  const fullPath = path.join(root, key);
  await fs.promises.mkdir(path.dirname(fullPath), { recursive: true });
  await fs.promises.writeFile(fullPath, bytes);
  return fullPath;
}

// report: { filepath, filename } of the IAS settlement row. Also the non-STP approval jobs' download.
async function downloadAndStore(caseRecord, report) {
  const bytes = await downloadFile({ filepath: report.filepath, filename: report.filename });
  const destKey = csrDestination({ now: new Date(), claimNo: caseRecord.claimNo, filename: report.filename });
  const csrFilePath = await writeToCsrRoot(destKey, bytes);
  return { csrFilePath, filename: report.filename };
}

async function persistOutcome(caseRecord, outcome) {
  return sequelize.transaction(async (transaction) => {
    const prevStatus = caseRecord.currentStatus;
    await Case.update({ currentStatus: 'CSR_SENT' }, { where: { id: caseRecord.id }, transaction });

    await queueDedupedTask(transaction, {
      caseId: caseRecord.id,
      taskType: 'CSR_REPORT',
      dedupeKey: null,
      payload: { csrFilePath: outcome.csrFilePath, claimNo: caseRecord.claimNo },
    });

    // The STP claim's audit snapshot, final: the whole path up to the settlement report (rawRef).
    const overrides = overridesFromEvents(await CaseEvent.findAll({ where: { caseId: caseRecord.id, reasonCode: 'MANUAL_OVERRIDE' }, transaction }));
    const fields = { ...(caseRecord.toJSON ? caseRecord.toJSON() : caseRecord), currentStatus: 'CSR_SENT' };
    await logEvent(transaction, {
      caseId: caseRecord.id,
      prevStatus,
      newStatus: 'CSR_SENT',
      message: `CSR downloaded to ${outcome.csrFilePath}`,
      rawRef: assessmentSummaryText(buildAssessmentSummary(fields, { overrides })),
    });
  });
}

async function run() {
  const cases = await Case.findAll({
    where: { currentStatus: 'CLAIM_CREATED', isStp: true },
    limit: config.csrUpload.batchLimit,
    order: [['createdAt', 'ASC']],
  });

  const results = [];
  for (const caseRecord of cases) {
    try {
      const status = await checkClaimStatus(caseRecord);
      if (!status.ready) {
        // Not an error — the report just isn't ready yet. Case stays at CLAIM_CREATED,
        // retried next run, no CaseEvent noise for a normal wait state.
        results.push({ caseId: caseRecord.id, ok: true, ready: false });
        continue;
      }

      const outcome = await downloadAndStore(caseRecord, status);
      await persistOutcome(caseRecord, outcome);
      results.push({ caseId: caseRecord.id, ok: true, ready: true });
    } catch (error) {
      // Genuine technical failure (IAS timeout/error, disk I/O error) — left at
      // CLAIM_CREATED for retry, same pattern as every other job.
      results.push({ caseId: caseRecord.id, ok: false, error: error.message });
    }
  }

  const processed = results.filter((r) => r.ok && r.ready).length;
  const pending = results.filter((r) => r.ok && !r.ready).length;
  const errors = results.filter((r) => !r.ok).map((r) => ({ caseId: r.caseId, error: r.error }));
  return { processed, pending, errors };
}

module.exports = { run, checkClaimStatus, findReadyReport, buildFromDatetime, csrDestination, downloadAndStore };
