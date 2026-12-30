const { Op } = require('sequelize');
const { sequelize, Case, CaseEvent } = require('../../db/models');
const config = require('../../config');
const { getClaimStatus } = require('../ias-claim-stp/iasClaimStatusClient');
const { buildFromDatetime, findReadyReport, downloadAndStore } = require('../ias-claim-stp/service');
const { statusAmounts } = require('../shared/iasAmounts');
const { queueDedupedTask } = require('../shared/emailTaskQueue');

// ias-claim-approval: a non-STP email claim waits at CLAIM_CREATED until JD3 approves it in IAS, a day or more
// later. Run by crontab (POST /api/jobs/ias-claim-approval/run, with api-claim-approval for API cases), not by the
// pipeline. Asks IAS Get Claim Status; once the claim has its settlement row (CL_STATUS_FC with a CSR file), saves
// what IAS paid and rejected (PAY_AMT, REJ_AMT) and moves the case to CLAIM_APPROVED. A rejection is REJ_AMT above
// zero; a full rejection is PAY_AMT 0. It downloads the CSR and emails it to the customer (CSR_REPORT), a full rejection
// too (owner, 2026-12-21). IAS also emails it, so the customer can get it twice: ULINK asked for its own email.
// The settlement row counts only 5 minutes after IAS made it (owner, 2026-12-21), so a JD3 correction is read first.
// Only cases created from CLAIM_APPROVAL_CREATED_FROM on (owner, 2026-12-30): customers of older claims get no late CSR.
// Not ready yet: the case waits for the next run. Technical failure (IAS error): the case stays, retried next run.

const BLOCK_NAME = 'ias-claim-approval';
const BUFFER_MS = 5 * 60 * 1000;

// The createdAt condition of both approval jobs. Throws when the start date is missing or not an ISO time with its zone:
// new Date() alone reads 05/01/2027 as 1 May.
const ISO_WITH_ZONE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?(Z|[+-]\d{2}:\d{2})$/;
function createdFromFilter() {
  const value = config.claimApproval.createdFrom;
  const from = new Date(ISO_WITH_ZONE.test(value) ? value : NaN);
  if (Number.isNaN(from.getTime())) throw new Error('CLAIM_APPROVAL_CREATED_FROM is missing or not a date with a time zone, for example 2027-01-05T00:00:00+07:00');
  return { [Op.gte]: from };
}

// The settlement row's CRT_DATETIME ("01162026_14:06") as a Date, in the server's local time: the server runs in the
// same time zone as IAS (owner, 2026-12-21; docs/deployment, server time zone). Null when IAS sends another shape, and
// the row then counts at once rather than never.
function settledAt(value) {
  const m = /^(\d{2})(\d{2})(\d{4})_(\d{2}):(\d{2})$/.exec(String(value ?? ''));
  return m ? new Date(Number(m[3]), Number(m[1]) - 1, Number(m[2]), Number(m[4]), Number(m[5])) : null;
}

/**
 * The claim's settlement row in IAS, with its amounts: { ready: false } until JD3 approved it.
 * since: when the case was created, so the answer covers every status row of the claim (the claim is approved days
 * after it was created; ias-claim-stp asks from today because an STP claim settles within the day).
 */
async function checkApproval({ claimNo, since }, now = new Date()) {
  const response = await getClaimStatus({ claimNo, fromDatetime: buildFromDatetime(new Date(since)) });
  const report = findReadyReport(response?.payload?.results);
  if (!report) return { ready: false };
  const madeAt = settledAt(report.CRT_DATETIME);
  if (madeAt && now - madeAt < BUFFER_MS) return { ready: false };
  return { ready: true, filename: report.FILENAME, filepath: report.PATH, ...statusAmounts(report) };
}

const amountsText = ({ payAmt, rejAmt }) => `paid ${payAmt ?? 'not given'}, rejected ${rejAmt ?? 'not given'}`;

// The CSR is downloaded first: a failed download leaves the case at CLAIM_CREATED for the next run.
async function persistApproval(caseRecord, approval) {
  const { csrFilePath } = await downloadAndStore(caseRecord, approval);
  await sequelize.transaction(async (transaction) => {
    const [moved] = await Case.update(
      { currentStatus: 'CLAIM_APPROVED', payAmt: approval.payAmt, rejAmt: approval.rejAmt },
      { where: { id: caseRecord.id, currentStatus: 'CLAIM_CREATED' }, transaction }
    );
    if (moved !== 1) throw new Error(`Case left CLAIM_CREATED while ${BLOCK_NAME} was running`);
    await CaseEvent.create({
      caseId: caseRecord.id,
      blockName: BLOCK_NAME,
      prevStatus: 'CLAIM_CREATED',
      newStatus: 'CLAIM_APPROVED',
      message: `Claim ${caseRecord.claimNo} approved in IAS (${approval.filename}): ${amountsText(approval)}. CSR downloaded to ${csrFilePath}`,
    }, { transaction });
    await queueDedupedTask(transaction, {
      caseId: caseRecord.id, taskType: 'CSR_REPORT', dedupeKey: approval.filename, payload: { csrFilePath, claimNo: caseRecord.claimNo },
    });
  });
}

// ponytail: no batch limit, one IAS call per waiting claim each run; add one with a "last checked" column if the
// JD3 queue grows past what one run can ask in time (a plain limit would starve the newest claims).
async function run() {
  const cases = await Case.findAll({
    where: { currentStatus: 'CLAIM_CREATED', isStp: { [Op.not]: true }, createdAt: createdFromFilter() },
    order: [['createdAt', 'ASC']],
  });

  const summary = { processed: 0, waiting: 0, errors: [] };
  for (const caseRecord of cases) {
    try {
      const approval = await checkApproval({ claimNo: caseRecord.claimNo, since: caseRecord.createdAt });
      if (!approval.ready) {
        summary.waiting += 1;
        continue;
      }
      await persistApproval(caseRecord, approval);
      summary.processed += 1;
    } catch (error) {
      summary.errors.push({ caseId: caseRecord.id, error: error.message });
    }
  }
  return summary;
}

module.exports = { run, checkApproval, amountsText, createdFromFilter };
