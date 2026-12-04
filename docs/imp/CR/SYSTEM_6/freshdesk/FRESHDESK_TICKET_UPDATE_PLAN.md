# Freshdesk ticket update plan

The pipeline updates the Freshdesk ticket status and custom fields of an email case while the case moves through the pipeline. This is for a demo on the trial account `dynrtech-help.freshdesk.com`. API cases are out of scope.

Status: Phase 1 done (2026-12-04). Phase 2 open.

## Phases

| Phase | Goal | Status | Date |
|---|---|---|---|
| 0 | Trial fields and statuses | Done | 2026-12-04 |
| 1 | Update utility and pipeline step | Done | 2026-12-04 |
| 2 | Demo run on dev | Open | |

## Phase 0: Trial fields and statuses

Done on 2026-12-04 through `POST /api/v2/admin/ticket_fields` and `PUT /api/v2/admin/ticket_fields/39000852920`. The field names are the same as in ULINK production (`freshdesk_ticket_fields.md`), so the code works there without changes.

| Field | Type | Trial id |
|---|---|---|
| `cf_ayasompo_case_number` | text | 39000854761 |
| `cf_ayasompo_claim_number` | text | 39000854762 |
| `cf_claim_no` | text | 39000854763 |
| `cf_claimant_name` | text | 39000854764 |
| `cf_policy_number` | text | 39000854765 |
| `cf_incurred_date` | date | 39000854766 |
| `cf_claim_amount` | number, whole numbers only | 39000854767 |

New statuses on the trial: Member Verify (8), Document Incomplete (9, SLA timer stops), Claim Submit (10). Open (2) is the Freshdesk default. Status numbers differ per account, so the code finds a status by its name.

## Rules (owner, 2026-12-04)

Status of the ticket, from the case `currentStatus`:

| Case status | Freshdesk status |
|---|---|
| Up to `RECOGNIZED` (and `NOT_RECOGNIZED`, `MANUAL_REVIEW`) | Open, no update |
| After member verification, passed or failed, and every later status not listed below | Member Verify |
| `INCOMPLETE` | Document Incomplete |
| `CLAIM_CREATED`, `CSR_SENT` | Claim Submit |

Custom fields:

| Field | Source | Filled from |
|---|---|---|
| `cf_ayasompo_case_number` (TPA Case Number) | `extractedFields.claim.insurer_case_number` | after the document check |
| `cf_ayasompo_claim_number` (TPA Claim Number) | `extractedFields.policy.issue_no`, the form claim number | after the document check |
| `cf_claimant_name` | `extractedFields.claimant.claimant_name` | after the document check |
| `cf_policy_number` | `extractedFields.policy.policy_no` | after the document check |
| `cf_incurred_date` | accident date, else appointment date (`claimDates().visit` in `modules/member-verification/sameDateClaims.js`) | after the document check |
| `cf_claim_no` | `Case.claimNo`, returned by IAS | IAS submit |
| `cf_claim_amount` | sum of `iasClaimPayload.Items[].PresentedAmt`, rounded | IAS submit |

The two TPA fields are the same values that the IAS payload sends as `TpaCaseNumber` and `TpaClaimNumber` (`modules/ias-claim-preparation/payloadBuilder.js`). An empty source leaves the field blank.

## Phase 1: Update utility and pipeline step

Files:

- `channels/freshdeskClient.js`: add `put`, next to `get` and `post`.
- `channels/freshdeskChannel.js`: add `updateTicket(ticketId, { status, fields })`. It is the one utility for all ticket property updates. It reads the ticket and finds the status number by name with `GET /admin/ticket_fields`, once per run. If the status or a field differs, it sends `PUT /tickets/{id}`. It returns `updated` or `unchanged`.
- New `modules/freshdesk-ticket-update/service.js`: a pipeline step with `run()` and `notConfiguredReason()`, like the other steps. It holds the two rule lists above: one list from case status to Freshdesk status, and one list of fields with their source and the stage that fills them. A new property later is one row in the field list.
- `modules/pipeline/service.js`: run the step after `member-verification`, after `document-checking`, and after `ias-claim-creation`. Then each status shows right after its own step.

Which cases the step reads:

- `source = 'EMAIL'`, changed in the last 24 hours, with an inbound `fd-ticket:<id>` email message. The ticket id comes from that message.
- If `CHANNEL_DRIVER` is not `freshdesk`, or the Freshdesk domain or key is empty, the step skips with a reason.

Errors: a failed update for one case is logged in the step result and tried again on the next run. It does not stop the pipeline and does not change the case.

Test: one small test file, `tests/freshdeskTicketUpdate.test.js`. It covers the status mapping, the field values for a sample case, and no PUT for an unchanged ticket.

No database change and no migration: the step compares with the live ticket.

## Phase 2: Demo run on dev

1. Send a claim email from the member mailbox to `support@dynrtech-help.freshdesk.com`.
2. Run the pipeline steps one at a time from the console ("Run this step"), so that each status shows on the ticket.
3. Make sure that the ticket shows Member Verify, then Document Incomplete or the filled fields, then Claim Submit with Claim No and Claim Amount.

## Known limits

- The steps run one after another in one pipeline run. A full run can move a ticket from Open to Claim Submit in about a minute.
- An update replaces the status that a person set by hand. In production, ULINK Ops use about 40 statuses for their own work, so ULINK must agree on this before production.
- One extra GET per case per step run.

## Phase log

| Date | Phase | Note |
|---|---|---|
| 2026-12-04 | 1 | Code done: `put` in `channels/freshdeskClient.js`, `updateTicket` in `channels/freshdeskChannel.js`, step `modules/freshdesk-ticket-update/service.js`, three places in `modules/pipeline/service.js`, test `tests/freshdeskTicketUpdate.test.js`. Live test on sample ticket 1: status Open to Member Verify and an amount, a repeat call sent nothing, then back to Open and the amount cleared. The step ran on dev with no email cases: nothing to update. The step does not show on the console workflow graph. For the demo, run single steps with `POST /api/jobs/pipeline/run` and body `{"steps": [...]}`. |
