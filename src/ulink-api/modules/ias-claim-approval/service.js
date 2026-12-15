const { Op } = require('sequelize');
const { sequelize, Case, CaseEvent } = require('../../db/models');
const { getClaimStatus } = require('../ias-claim-stp/iasClaimStatusClient');
const { buildFromDatetime, findReadyReport } = require('../ias-claim-stp/service');
const { statusAmounts } = require('../shared/iasAmounts');

// ias-claim-approval: a non-STP email claim waits at CLAIM_CREATED until JD3 approves it in IAS, a day or more
// later. Run by crontab (POST /api/jobs/ias-claim-approval/run, with api-claim-approval for API cases), not by the
// pipeline. Asks IAS Get Claim Status; once the claim has its settlement row (CL_STATUS_FC with a CSR file), saves
// what IAS paid and rejected (PAY_AMT, REJ_AMT) and moves the case to CLAIM_APPROVED. A rejection is REJ_AMT above
// zero; a full rejection is PAY_AMT 0. No CSR download and no customer email: JD3's path in IAS does that.
// Not ready yet: the case waits for the next run. Technical failure (IAS error): the case stays, retried next run.

const BLOCK_NAME = 'ias-claim-approval';

/**
 * The claim's settlement row in IAS, with its amounts: { ready: false } until JD3 approved it.
 * since: when the case was created, so the answer covers every status row of the claim (the claim is approved days
 * after it was created; ias-claim-stp asks from today because an STP claim settles within the day).
 */
async function checkApproval({ claimNo, since }) {
  const response = await getClaimStatus({ claimNo, fromDatetime: buildFromDatetime(new Date(since)) });
  const report = findReadyReport(response?.payload?.results);
  if (!report) return { ready: false };
  return { ready: true, filename: report.FILENAME, ...statusAmounts(report) };
}

const amountsText = ({ payAmt, rejAmt }) => `paid ${payAmt ?? 'not given'}, rejected ${rejAmt ?? 'not given'}`;

async function persistApproval(caseRecord, approval) {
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
      message: `Claim ${caseRecord.claimNo} approved in IAS (${approval.filename}): ${amountsText(approval)}`,
    }, { transaction });
  });
}

// ponytail: no batch limit, one IAS call per waiting claim each run; add one with a "last checked" column if the
// JD3 queue grows past what one run can ask in time (a plain limit would starve the newest claims).
async function run() {
  const cases = await Case.findAll({
    where: { currentStatus: 'CLAIM_CREATED', isStp: { [Op.not]: true } },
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

module.exports = { run, checkApproval, amountsText };
