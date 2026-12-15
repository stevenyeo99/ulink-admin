const { Case } = require('../../db/models');
const { runApiJob } = require('../api-pipeline/runApiJob');
const { checkApproval, amountsText } = require('../ias-claim-approval/service');

// api-claim-approval: the API flow's ias-claim-approval. A non-STP API claim waits at API_CLAIM_REVISED until JD3
// approves it in IAS. Once IAS has its settlement row, saves PAY_AMT / REJ_AMT (ulink_cases payAmt, rejAmt) and moves
// the case to API_CLAIM_APPROVED. Run with ias-claim-approval by crontab, not by the API pipeline.
//
//   input:  { 'api-claim-intake': { clNo } }
//   output: { filename, payAmt, rejAmt }   (or WAITING while JD3 has not approved it)

async function processCase({ caseRecord, input }) {
  const claimNo = input['api-claim-intake'].clNo;
  const approval = await checkApproval({ claimNo, since: caseRecord.createdAt });
  if (!approval.ready) return { wait: true, output: { reason: 'Not approved in IAS yet' } };

  const { filename, payAmt, rejAmt } = approval;
  return {
    output: { filename, payAmt, rejAmt },
    nextStatus: 'API_CLAIM_APPROVED',
    save: (transaction) => Case.update({ payAmt, rejAmt }, { where: { id: caseRecord.id }, transaction }),
    message: `Claim ${claimNo} approved in IAS (${filename}): ${amountsText(approval)}`,
  };
}

// ponytail: no batch limit, same reason as ias-claim-approval.
const job = {
  name: 'api-claim-approval',
  inputStatus: 'API_CLAIM_REVISED',
  inputs: ['api-claim-intake'],
  process: processCase,
};

module.exports = { run: () => runApiJob(job), job };
