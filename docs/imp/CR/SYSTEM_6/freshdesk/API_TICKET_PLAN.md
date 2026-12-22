# API case: member email address and Freshdesk ticket fields

This plan covers two owner requests from 2026-12-16, after Freshdesk CR test 6 (ticket 16):

1. A system setting that sends API member emails to the member's own address or to one default address.
2. An API case that has a Freshdesk ticket gets the same ticket status and custom field updates as an email case.

We build one phase at a time. Each phase waits for owner approval, and gets a code review and a suggested commit message.

## Owner decisions (2026-12-16)

- The setting "API cases: send member emails to" has two choices: one default address (`API_CASE_CUSTOMER_EMAIL`) or the member's own address. The default is the default address, so nothing changes until a super admin switches it.
- The member's own address: the claim form address first, then the IAS member `EMAIL`. If neither exists, the email goes to `API_CASE_CUSTOMER_EMAIL`, and the team note says that the member had no address.
- Only a case with a Freshdesk ticket gets ticket updates. A case with no ticket gets none.
- Status table for API cases. Every other API status leaves the ticket status as it is.

| API case status | Freshdesk status |
|---|---|
| `API_INCOMPLETE`, `API_CLAIM_SUSPENDED` | JD1-Pending Doc |
| `API_CLAIM_REVISED` | JD2-Pending Approval |
| `API_CSR_SENT`, `API_CLAIM_APPROVED` | JD3-Approved |
| A status above, when IAS paid 0 (`Case.payAmt` 0: STP from the revise answer, non-STP from Get Claim Status) | JD3-Rejected (owner, 2026-12-22; JD2-Rejected before) |

- API values for the fields that have an email meaning:

| Field | API case value |
|---|---|
| AYASOMPO Case Number | TPA case number (`Case.tpaCaseNumber`) |
| Claim Submitted Date | IAS claim creation date (`crtDate`, api-claim-intake output) |
| Complete Claim Date | First time the document check passed |
| No of Documents | Pages (images) in the console submissions of the latest download |
| Claims Uploaded Date, Case Uploaded By | Empty (ULINK uploads nothing for an API claim) |
| Case Done By | STPAI after the IAS revision |

All other fields use the email rules, with the values read through `apiCaseView` (`modules/api-pipeline/caseView.js`).

## Phase 1: member email setting

- `modules/settings/settings.js`: one entry in `DEFAULTS` and `CHOICES`. No migration: defaults live in code, and a saved value is a row like the other switches.
- `src/ulink-console/src/pages/StpSettingsPage.tsx`: one choice on System settings, the same way as `apiPolicyMode`.
- `modules/api-email-sender/service.js`, `recipientFor`: the customer address follows the setting. If the form address does not look like a valid email address, the code skips it and uses IAS. A person's correction on the case page counts.
- Test: each choice, a bad form address, no address at all.

## Phase 2: API ticket fields and statuses

- `modules/freshdesk-ticket-update/service.js`: also select API cases with an `fd-ticket:` message, read their values through `apiCaseView`, and use the API status table and field values above. The once-per-status rule (test 5) stays.
- `modules/pipeline/service.js`: the step also runs at the end of the API pipeline.
- The approval cron job (`ias-claim-approval`) does not change. It moves an approved API case to `API_CLAIM_APPROVED`, and the next API pipeline run updates the ticket.
- Test: an API case with a ticket, an API case with no ticket, an approved API case.

## Phase 3: live test and documents

- Dev: an API pipeline run fills the custom fields on ticket 16 and leaves its status as it is.
- Dev: with the setting on the member's own address, a new held request creates its ticket for that address.
- If JD3 approves claim 2610080016 in IAS staging, ticket 16 gets JD3-Approved and the approved amount.
- Add the results as tests 8 and 9 in `FRESHDESK_TEST_PLAN.md`. Update the API case flowchart and the release guide.

## Phase log

| Date | Phase | Note |
|---|---|---|
| 2026-12-16 | 0 | Plan written with the owner decisions. Next: owner approval of Phase 1. |
| 2026-12-16 | 1 | Code done: setting `apiMemberOwnEmail` (off by default, `modules/settings/settings.js`), a switch under System settings, `recipientFor` in `modules/api-email-sender/service.js`. It covers every member email, including the settlement report. A case keeps a member address once used. The default address does not stay. No address: the default address and a case event `API_MEMBER_EMAIL_DEFAULT`, not a line in the team email. Tests 16, full suite 874 pass. Next: owner approval of Phase 2. |
| 2026-12-16 | 2 | Code done: `modules/freshdesk-ticket-update/service.js` takes a source. API: cases with an outbound `fd-ticket:` message (the newest ticket), values through `apiCaseView`, the API status table and fields. Step `api-freshdesk-ticket-update` at the end of the API pipeline and after the API review lane sender, so a release updates the ticket at once. Code review changes: page count from the latest download's image counts; no type or fields before recognition or at `API_MANUAL_REVIEW`. Tests: full suite 878 pass. Next: Phase 3 live test (type `rs` first). |
| 2026-12-16 | 3 | Test 8 pass: ticket 16 got 14 custom fields, status stayed JD1-Pending Doc (run `fd2bdc43`). Open: test 9 (member address switch), approval check, flowchart and release guide. |
| 2026-12-16 | 3 | Test 9 skipped for now (owner): the sample form addresses are real customer mailboxes. API case flowchart notes updated (setting, ticket step); the diagram has no new box, so the SVG stays. Release guide: nothing to add (no migration, no `.env` value, the switch is off by default). Open: test 9, the approval check on ticket 16 after JD3 approves claim 2610080016. |
| 2026-12-16 | 3 | Test 10 pass: member reply on ticket 16, revision at 15:11, ticket 16 JD2-Pending Approval with Case Done By STPAI. Open: the approval check after JD3 approves claim 2610080016. |
| 2026-12-16 | 3 | Test 11 pass: approval of claim 2610080016, ticket 16 JD3-Approved with the approved amount and Case Approved By STPAI. Phase 3 done except test 9 (skipped, needs a sample with a test mailbox on the form). |
