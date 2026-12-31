# Freshdesk ticket update plan

The pipeline updates the Freshdesk ticket status and custom fields of an email case while the case moves through the pipeline. The demo runs on the trial account `ulinkassist.freshdesk.com`. API cases are out of scope.

Status: Phase 4 done (2026-12-14). Phase 5 open.

## Phases

| Phase | Goal | Status | Date |
|---|---|---|---|
| 0 | Trial fields and statuses | Done | 2026-12-04 |
| 1 | Update utility and pipeline step | Done | 2026-12-04 |
| 2 | Rules for the ULINK fields and statuses | Done | 2026-12-14 |
| 3 | Code: status rules, Type, field list | Done | 2026-12-14 |
| 4 | Page count on the folder upload path | Done | 2026-12-14 |
| 5 | Demo on the trial, flowchart, code review | Open | |
| 6 | Fields that wait for IAS | Part done: Company Name and Policy Holder Name (2026-12-14). Approved amount blocked (IAS) | |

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
| LOG Amount | `cf_log_amount` | paragraph | created 2026-12-31 |
| Console Barcode | `cf_console_barcode` | text | created 2026-12-31 |

Statuses added on the trial: JD1-Pending Doc (8, SLA timer stops), JD2-Voided (9), JD2-Pending Approval (10), JD3-Approved (11). JD2-Rejected was added on 2026-12-21 (SLA timer runs). It was renamed to JD3-Rejected (12) on 2026-12-22. Open (2) is the Freshdesk default. Type choice added: Claim Submission (12). Status numbers differ per account, so the code finds a status by its name.

Production check (2026-12-14, live production field list): all 20 fields, the 4 statuses and the Claim Submission type exist in production with the same keys and choice text. Policy Holder Name is `cf_member_name` on both accounts. Only gap: production needs the STPAI choice in the three "By" dropdowns. VD adds it by hand, or `node --env-file=.env.prod scripts/freshdeskSetup.js` adds it (dry run first, `--apply` only with ULINK approval). Production also makes several fields required for agents (for example Console Barcode, LOG Amount), and the trial does not.

Phase 1 below describes the first build for the 2nd trial (`dynrtech-help`) demo. Phase 3 changed it to the rules in this plan.

## Rules (owner, 2026-12-14)

These rules replace the demo rules of 2026-12-04 (Member Verify, Document Incomplete, Claim Submit, `cf_incurred_date`, `cf_claim_no`). They cover only the values that do not wait for IAS.

Status of the ticket, from the case `currentStatus`:

| Case status | Freshdesk status |
|---|---|
| `MEMBER_REVIEW_REQUIRED`, for every reason | JD2-Voided |
| `INCOMPLETE` | JD1-Pending Doc |
| `CLAIM_CREATED` | JD2-Pending Approval |
| `CSR_SENT` | JD3-Approved |
| `CLAIM_APPROVED` (non-STP, JD3 approved it in IAS) | JD3-Approved |
| A status above, when IAS paid 0 (`Case.payAmt` 0: STP from the submit answer, non-STP from Get Claim Status) | JD3-Rejected (owner, 2026-12-22; JD2-Rejected before) |
| Every other status | No update. The step does not touch the status. |

Freshdesk sets Open on a new ticket, and the step never sets Open. So when a member replies with the missing documents, the ticket stays at JD1-Pending Doc until the case reaches the next status in the table, unless a Freshdesk automation reopens it. In production, the step also leaves the statuses that Ops set between these four.

Type: "Claim Submission" (the default field `ticket_type`), once the case is `RECOGNIZED` or later.

Custom fields. A field is sent when its source has a value. An empty source sends nothing and never clears a field.

| Field | Source | Has a value from |
|---|---|---|
| `cf_company_name` | IAS policy holder type `POHO_TYPE_I` (individual): "AYAS". Any other type (G group, E employee): `extractedFields.policy.company_name` | member verification |
| `cf_member_name` (Policy Holder Name) | `POHO_TYPE_I`: `extractedFields.policy.policy_holder_name`. Any other type: `extractedFields.policy.company_name` | member verification |
| `cf_policy_number` | `extractedFields.policy.policy_no` | claim recognition |
| `cf_ayasompo_case_number` | `extractedFields.claim.insurer_case_number` | claim recognition |
| `cf_ayasompo_claim_number` | `extractedFields.policy.issue_no`, the form claim number | claim recognition |
| `cf_claimant_name` | `extractedFields.claimant.claimant_name` | claim recognition |
| `cf_name_of_the_bank` | `extractedFields.bank.bank_name` | claim recognition |
| `cf_name_of_bank_account_holder` | `extractedFields.bank.bank_account_name` | claim recognition |
| `cf_bank_account_number` | `extractedFields.bank.bank_account_number` | claim recognition |
| `cf_claim_amount` | `extractedFields.claim.total_claim_amount`, the form total, rounded | claim recognition |
| `cf_approved_claim_amount` | STP case only (`Case.isStp` true): `iasClaimResult.payload.totalApprovedAmt`, the IAS claim submit answer, rounded. Non-STP: empty | claim creation |
| `cf_claim_submitted_date` | received date of the ticket's first email | email intake |
| `cf_complete_claim_date` | date of the first case event to `MEMBER_VERIFIED` (all document checks passed, or a person confirmed them) | document checking |
| `cf_dental_or_vision` | benefit type of the claim submitted to IAS (`Items[].BenefitType` in `iasClaimPayload`): DT is Dental Claim, VS is Vision Claim, any other is None. A voucher with no type leaves the field empty. Changed 2026-12-22 (owner): it was the document check's benefit type | IAS claim creation (API: claim revision) |
| `cf_no_of_documents` | `consoleUploadResult.pageCount`, the pages of the merged PDF | console upload |
| `cf_claims_uploaded_date` | console upload date | console upload |
| `cf_case_uploaded_by` | "STPAI" | console upload |
| `cf_claim_number` | `Case.claimNo`, returned by IAS | `CLAIM_CREATED` |
| `cf_case_done_by` | "STPAI" | `CLAIM_CREATED` |
| `cf_case_approved_by` | "STPAI" for every approved claim: STP at `CSR_SENT`, non-STP at `CLAIM_APPROVED` (owner, 2026-12-15). | `CSR_SENT`, `CLAIM_APPROVED` |

Dates go as `YYYY-MM-DD` in Myanmar time. Freshdesk shows them as "21 Nov, 2026".

Owner decisions (2026-12-14): Claim Amount is the form total, not the IAS claim lines. JD2-Voided covers every member review reason. A status not in the table is left as it is. Case Approved By is STPAI for STP claims only (changed 2026-12-15: every approved claim). Complete Claim Date is the first `MEMBER_VERIFIED` date.

Owner decisions after the code review (2026-12-14):

- The step sends a ticket status once each time the case reaches that status. It records the send as a case event (block `freshdesk-ticket-update`). So a status that Ops set by hand later stays. Type and fields still go whenever the ticket differs.
- A case that is not a claim yet (before recognition, `NOT_RECOGNIZED`, `MANUAL_REVIEW`) gets no type and no fields.
- The step runs once, at the end of each pipeline run, to keep the Freshdesk calls low.

The policy holder type is `payload.policyholder.SCMA_OID_POHO_TYPE` in the IAS Get Member Information response, which member verification saves as `Case.iasMemberInfoResponse` (added by IAS, 2026-12-14). The names come from the claim form; IAS only says individual or group (owner, 2026-12-14). A case verified before the IAS change has no `policyholder` section, so both fields stay empty until member verification runs again.

An STP claim sends `isValidation: 'Y'`, so IAS validates it at submit and returns `totalApprovedAmt` (owner, 2026-12-14). The only sample is the spec example `docs/imp/day1/IAS/ias_claim_submission_api.json`. The Phase 5 demo with an STP claim must show that the real answer fills it.

Approved Claim Amount comes from `Case.payAmt` (IAS `PAY_AMT`). An STP claim saves it from `totalApprovedAmt` at submit. A non-STP claim saves it when the claim approval job (`ias-claim-approval`, run by crontab) finds the claim's settlement row in Get Claim Status (2026-12-15). That job also moves the case to `CLAIM_APPROVED`, which gives JD3-Approved.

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

## Phase 2: Rules

Done on 2026-12-14. The owner approved the rules above.

## Phase 3: Code

Files:

- `modules/freshdesk-ticket-update/service.js`: replace the status rules and the field list with the rules above. Remove the stage gates: a field is sent when its value exists. Remove the demo statuses, `cf_incurred_date` and `cf_claim_no`.
- `channels/freshdeskChannel.js`: `updateTicket` also sends Type (`type`), and compares it with the live ticket like the other values.
- `modules/pipeline/service.js`: run the step once, at the end of the pipeline run, in place of the three runs after single steps.
- `tests/freshdeskTicketUpdate.test.js`: the status rules, the field values for a sample case, and Type.

No database change and no migration.

## Phase 4: Page count on the folder upload path

The folder upload path of the console upload does not keep a page count in `consoleUploadResult`. This phase adds it, so that No of Documents is filled on both upload paths.

## Phase 5: Demo on the trial

1. Send a claim email from the member mailbox to `support@ulinkassist.freshdesk.com`.
2. Run the pipeline steps one at a time with `POST /api/jobs/pipeline/run` and body `{"steps": [...]}`, with `freshdesk-ticket-update` after each step, so that each status shows on the ticket.
3. Make sure that the ticket shows Claim Submission and the form fields, then JD1-Pending Doc or JD2-Voided where the case stops, then JD2-Pending Approval with the Claim Number.
4. Update `docs/system/flowchart/EMAIL_CASE_FLOWCHART.md`, and run the code review.

## Phase 6: Fields that wait for IAS

Starts when IAS returns the policy holder data and the approved amount. Each new value is one row in the field list.

Before production: add STPAI to the three "By" dropdowns, test the production required fields on the trial, and get ULINK agreement that the pipeline may change a ticket status. Set up a Freshdesk automation that reopens a ticket (Open) when the customer replies: the pipeline never sets Open (owner, 2026-12-15). Do it on the trial too.

## Known limits

If the database write that records a sent status fails after the ticket PUT, the run reports an error for the case. The next run sends the status again, and can overwrite a status that Ops set in that time. This needs a database failure at that exact moment, so it stays as it is.

- The step runs at the end of the pipeline run. A ticket shows only the status of the case at that moment, so a case that passes INCOMPLETE and CLAIM_CREATED in one run shows only the last one.
- An update to one of the four statuses replaces the status that a person set by hand. In production, ULINK Ops use about 40 statuses for their own work, so ULINK must agree on this before production.
- One extra GET per changed case per pipeline run.

## Phase log

| Date | Phase | Note |
|---|---|---|
| 2026-12-04 | 1 | Code done: `put` in `channels/freshdeskClient.js`, `updateTicket` in `channels/freshdeskChannel.js`, step `modules/freshdesk-ticket-update/service.js`, three places in `modules/pipeline/service.js`, test `tests/freshdeskTicketUpdate.test.js`. Live test on sample ticket 1: status Open to Member Verify and an amount, a repeat call sent nothing, then back to Open and the amount cleared. The step ran on dev with no email cases: nothing to update. The step does not show on the console workflow graph. For the demo, run single steps with `POST /api/jobs/pipeline/run` and body `{"steps": [...]}`. |
| 2026-12-14 | 0 | New trial `ulinkassist.freshdesk.com` (3rd). Fields, statuses and type set up from the ULINK requirement with `scripts/freshdeskSetup.js` and `scripts/freshdeskTicketFields.json`, ids in Phase 0. Policy Holder Name changed to `cf_member_name` on the trial to match production (owner decision). Next: a plan to change the step to the new fields and statuses. |
| 2026-12-14 | 2 | Rules approved by the owner for the ULINK fields and statuses that do not wait for IAS: Rules section and Phases 3 to 6. Next: Phase 3 code. |
| 2026-12-14 | 3 | Code done: `modules/freshdesk-ticket-update/service.js` (status table, Type, 17-field list with no stage gates; the ticket's first email date and the first `MEMBER_VERIFIED` event read with the case), `updateTicket` sends Type (`channels/freshdeskChannel.js`), the step also runs after `console-barcode` and `ias-claim-stp` (`modules/pipeline/service.js`), test `tests/freshdeskTicketUpdate.test.js` (7 tests). Full test suite passes (841). The step ran on dev with no email cases: nothing to update. Next: Phase 4. |
| 2026-12-14 | 3 | Code review changes: no type or fields before a case is a claim; a missing status name no longer blocks the type and fields; each ticket status is sent once per case status, recorded as a `freshdesk-ticket-update` case event (owner); the step runs once at the end of the pipeline run (owner). Not changed: a stale JD status after the case moves on (owner rule), the claim total is a number in the schema, No of Documents is pages by the requirement (folder path is Phase 4). Tests 8, full suite 842 pass. |
| 2026-12-14 | 4 | Code done: `countPages` in `modules/console-upload/mergePdf.js` (same PDF and image rules as `mergeToPdf`, shared by `pageKind`); the folder method stores `pageCount` in `consoleUploadResult` (`modules/console-upload/service.js`). A file that cannot be read leaves the count empty and does not stop the upload. Test in `tests/mergePdfImageDpi.test.js`. Full suite passes. Next: Phase 5 demo. |
| 2026-12-14 | 4 | Code review change: a failed page count is logged (`logger.warn`, case id and error). The count stays empty rather than a partial total. |
| 2026-12-14 | 6 | IAS added `policyholder.SCMA_OID_POHO_TYPE` to Get Member Information. Company Name and Policy Holder Name added to the field list (owner rule: names from the claim form, IAS type decides individual or group; only `POHO_TYPE_I` is individual). Test 9 passes. Still blocked: Approved Claim Amount and JD3-Approved for non-STP claims (Get Claim Status). |
| 2026-12-14 | 6 review | 1 finding fixed: member verification logs a same-status event each time it rechecks a MEMBER_REVIEW_REQUIRED case, so the ticket went back to JD2-Voided on every run. Now only a real status change, or this step's own record, counts (`statusSent`). Test 10 passes. |
| 2026-12-14 | 6 | Approved Claim Amount added for STP cases only, from `totalApprovedAmt` in the IAS claim submit answer (owner). Non-STP stays empty until Get Claim Status has the amount. Test 11 passes. |
| 2026-12-14 | 6 review | 3 findings. Fixed: the query loads only real status changes and this step's own records, so member review rechecks no longer pile up events. Fixed: Approved Claim Amount needs a claim number, so an STP claim that IAS rejected stays empty. Kept as a known limit: a failed record after a successful status PUT resends the status once. |
| 2026-12-15 | 6 | Approved Claim Amount reads `Case.payAmt` (IAS `PAY_AMT`) for STP and non-STP claims. `CLAIM_APPROVED` (non-STP, JD3 approved it in IAS, found by the crontab job `ias-claim-approval`) gives JD3-Approved. A case with no amount sends nothing, so a value already on the ticket stays. |
| 2026-12-15 | 6 | Case Approved By is STPAI for every approved claim, also non-STP at `CLAIM_APPROVED` (owner). JD1-Pending Doc stays set by the pipeline at release. Open after a customer reply is a Freshdesk automation, added to the steps before production. |
| 2026-12-31 | 6 | LOG Amount and Console Barcode added (owner), because production makes them mandatory for agents. LOG Amount gets 0 and Console Barcode gets NA, only while the ticket field is empty. Console Barcode then gets the newest console barcode of the case. STPAI added to the three "By" dropdowns in production. |
| 2026-12-31 | 6 | A new ticket for an API request carries the type Claim Submission and the custom fields (owner), because production makes nine of them mandatory for agents. A value that is not known yet gets a placeholder: NA, 0, or STPAI for Case Uploaded By. The ticket update replaces the placeholders later. The mandatory default field Company is not sent. |
| 2026-12-31 | 6 | Each ticket update now fills every empty mandatory field with a placeholder (NA, 0, or STPAI for Case Uploaded By), not only LOG Amount and Console Barcode. Freshdesk refuses an update while one mandatory field is empty (UAT ticket 43). |
