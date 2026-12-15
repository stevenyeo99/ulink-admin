// The paid and rejected amounts of an IAS claim answer, as ulink_cases keeps them (payAmt, rejAmt).
// Submit and revise answers (CL_CLAIM_API, claim_revision) give them as totalApprovedAmt / totalRejectedAmt.
// Get Claim Status gives them on its settlement row (CL_STATUS_FC) as PAY_AMT / REJ_AMT.
// A missing or non-numeric value is null: IAS did not say.

function amount(value) {
  const number = Number(value);
  return value != null && value !== '' && Number.isFinite(number) ? number : null;
}

function submitAmounts(response) {
  const payload = response?.payload;
  return { payAmt: amount(payload?.totalApprovedAmt), rejAmt: amount(payload?.totalRejectedAmt) };
}

function statusAmounts(row) {
  return { payAmt: amount(row?.PAY_AMT), rejAmt: amount(row?.REJ_AMT) };
}

module.exports = { submitAmounts, statusAmounts };
