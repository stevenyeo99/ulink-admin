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

Since 2026-12-14 the trial account is `ulinkassist.freshdesk.com` (3rd trial, email configuration id 68000070116). The fields and statuses come from the ULINK requirement (`docs/imp/freshdesk/freshdesk_custom_field.md`).

You set up an account with `src/ulink-api/scripts/freshdeskSetup.js`. It reads the list in `scripts/freshdeskTicketFields.json`. Without `--apply` it only prints the plan. With `--apply` it creates missing fields and adds missing choices. It never renames or deletes. To change the setup, edit the JSON, do a dry run, then apply.

| Field | API name | Type | Trial id |
|---|---|---|---|
| Company Name | `cf_company_name` | text | 68000850102 |
| Policy Holder Name | `cf_member_name` (created as "Member Name", same key as production) | text | 68000850149 |
| Policy Number | `cf_policy_number` | text | 68000850104 |
| Claim Number | `cf_claim_number` | text | 68000850105 |
| AYASOMPO Case Number | `cf_ayasompo_case_number` | text | 68000850106 |
| AYASOMPO Claim Number | `cf_ayasompo_claim_number` | text | 68000850107 |
| Claimant Name | `cf_claimant_name` | text | 68000850108 |
| Name of the Bank | `cf_name_of_the_bank` | text | 68000850109 |
| Name of Bank account holder | `cf_name_of_bank_account_holder` | text | 68000850110 |
| Bank Account Number | `cf_bank_account_number` | text | 68000850111 |
| No of Documents | `cf_no_of_documents` | number | 68000850112 |
| Claim Amount | `cf_claim_amount` | number, whole numbers only | 68000850113 |
| Approved Claim Amount | `cf_approved_claim_amount` | number, whole numbers only | 68000850114 |
| Claim Submitted Date | `cf_claim_submitted_date` | date | 68000850115 |
| Complete Claim Date | `cf_complete_claim_date` | date | 68000850116 |
| Claims Uploaded Date | `cf_claims_uploaded_date` | date | 68000850117 |
| Case Uploaded By | `cf_case_uploaded_by` | dropdown: STPAI | 68000850118 |
| Case Done By | `cf_case_done_by` | dropdown: STPAI | 68000850119 |
| Case Approved By | `cf_case_approved_by` | dropdown: STPAI | 68000850120 |
| Dental or Vision | `cf_dental_or_vision` | dropdown: Dental Claim, Vision Claim, None | 68000850121 |

Statuses added on the trial: JD1-Pending Doc (8, SLA timer stops), JD2-Voided (9), JD2-Pending Approval (10), JD3-Approved (11). Open (2) is the Freshdesk default. Type choice added: Claim Submission (12). Status numbers differ per account, so the code finds a status by its name.

Production check (2026-12-14, live production field list): all 20 fields, the 4 statuses and the Claim Submission type exist in production with the same keys and choice text. Policy Holder Name is `cf_member_name` on both accounts. Only gap: production needs the STPAI choice in the three "By" dropdowns. VD adds it by hand, or `node --env-file=.env.prod scripts/freshdeskSetup.js` adds it (dry run first, `--apply` only with ULINK approval). Production also makes several fields required for agents (for example Console Barcode, LOG Amount), and the trial does not.

The Rules and Phase 1 sections below still describe the demo fields and statuses of the 2nd trial (`dynrtech-help`). A new plan will change them to this list.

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
| 2026-12-14 | 0 | New trial `ulinkassist.freshdesk.com` (3rd). Fields, statuses and type set up from the ULINK requirement with `scripts/freshdeskSetup.js` and `scripts/freshdeskTicketFields.json`, ids in Phase 0. Policy Holder Name changed to `cf_member_name` on the trial to match production (owner decision). Next: a plan to change the step to the new fields and statuses. |
