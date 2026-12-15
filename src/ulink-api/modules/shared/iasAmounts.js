// The paid and rejected amounts of an IAS claim answer, as ulink_cases keeps them (payAmt, rejAmt).
// Submit and revise answers (CL_CLAIM_API, claim_revision) give them as totalApprovedAmt / totalRejectedAmt.
// A missing or non-numeric value is null: IAS did not say.

function amount(value) {
  const number = Number(value);
  return value != null && value !== '' && Number.isFinite(number) ? number : null;
}

function submitAmounts(response) {
  const payload = response?.payload;
  return { payAmt: amount(payload?.totalApprovedAmt), rejAmt: amount(payload?.totalRejectedAmt) };
}

module.exports = { submitAmounts };
