# Freshdesk CR test plan

This file tracks the end-to-end tests of the Freshdesk CR (`docs/imp/freshdesk/20261214_Freshdesk_Requirement.md`). This round covers two parts only: the Freshdesk integration (ticket custom fields and statuses) and the release of email drafts. We run one test at a time, in the order of the table. After each run, update its row: status, date and the result in a few words. Put the details of a run under its test below.

Status values: `Not run`, `In progress`, `Pass`, `Fail`, `Blocked` (waiting for something outside the test).

Environment: dev API with `CHANNEL_DRIVER=freshdesk`, the Freshdesk trial `ulinkassist`, IAS staging, and LM Studio for the AI reading.

Sample claim subject (fixed format, the policy is the second `[ ]` value):

```
AYA SOMPO - Reimbursement Claim Submission [IRRAWADDY GREEN TOWERS LIMITED] [AYA/YGN/AYH/25000570] [Kaung Nyan Linn] CRM:0001032
```

## Status

| # | Test | Checks | Status | Date | Result |
|---|------|--------|--------|------|--------|
| 1 | Email policy list: Only these policies | Intake | Pass | 2026-12-15 | Ticket 7 became a case. Tickets 8 and 9 skipped with the right reasons. |
| 2 | Email missing documents | Draft as private note, release as reply, JD1-Pending Doc, form fields, Open on customer reply | Pass | 2026-12-15 | Retest after a reset: the draft dropped the item marked OK, the customer was asked only for the medical report, ticket 10 at JD1-Pending Doc. A customer reply set it to Open. |
| 3 | Email STP claim | All custom fields, JD2-Pending Approval, Claim Number, JD3-Approved, Approved Claim Amount, Case Approved By STPAI | Blocked | 2026-12-15 | Skipped for now: waits for a new claim sample from AYA. Not STP in four tries. Ticket 11: OP limit 1,000 MMK and an open review point (moved to test 7). Ticket 13: SAME_DATE_CLAIM (moved to test 4). Ticket 14 (sample 5, claim 2612150002): diagnosis R69 (visit text gives no illness), balance not checked, diagnosis unsure. Ticket 15 (Kaung Nyan Linn, claim 2612150003): documents passed after 5 corrections, then diagnosis R69 (AI pick J31 at 0.4; the candidate list had no acute cold code). Needs a sample on policy 25000570 (the only sample policy where IAS staging gives the policy number for the balance check) with one clear diagnosis. |
| 4 | Email member check fails | JD2-Voided, team notice as private note | Pass | 2026-12-15 | Ticket 13 (sample 2, Hsu Myat Pyae): SAME_DATE_CLAIM, IAS already has claim 2611030001. Ticket at JD2-Voided, the team notice is a private note, the customer got only the acknowledgement. |
| 5 | A status that Ops set by hand | The pipeline does not overwrite it | Pass | 2026-12-16 | Ticket 14 (case at `CLAIM_CREATED`) set to Pending by hand. Pipeline run `971408ca`: the ticket update step changed 0 tickets, ticket 14 stays Pending, no new status send. |
| 6 | API missing documents | New draft ticket at JD1-Pending Doc, release replies on the same ticket | Pass | 2026-12-16 | AYA-CL-26043392 (claim 2610080016): the held request created ticket 16 at JD1-Pending Doc with the draft as a private note. The release replied to the member on ticket 16. No second ticket. |
| 7 | Email non-STP claim approved by JD3 | JD3-Approved, Approved Claim Amount, Case Approved By STPAI | Pass | 2026-12-15 | Ticket 11, claim 2612150001: JD2-Pending Approval, then JD3-Approved after the JD3 approval in IAS. Approved Claim Amount 0 (IAS PAY_AMT 0, REJ_AMT 145,000), Case Approved By STPAI. Fixed on the way: attachment download timeout, approval event outside the transaction. |
| 8 | API ticket fields (API_TICKET_PLAN.md Phase 2) | Custom fields on an API ticket, status per the API table, no update without a ticket | Pass | 2026-12-16 | Ticket 16 (case at `API_CLAIM_SUSPENDED`): API pipeline run `fd2bdc43` filled 14 custom fields, the status stayed JD1-Pending Doc. |
| 9 | API member email setting (API_TICKET_PLAN.md Phase 1) | With the switch on, a new held request opens its ticket for the member's own address | Not run | 2026-12-16 | Skipped for now (owner): the sample form addresses are real customer mailboxes. Needs a sample whose form address is a test mailbox. |
| 10 | API member reply on the ticket | Reply sets Open, joins the API case, file to the IAS console, revision, JD2-Pending Approval | Pass | 2026-12-16 | Reply on ticket 16 with a test eye record: Open, joined case `146a7b49`, no new case, upload VSQCG12643, claim 2610080016 revised at 15:11, ticket 16 JD2-Pending Approval with Case Done By STPAI. |
| 11 | API claim approved by JD3 | JD3-Approved, Approved Claim Amount, Case Approved By STPAI on the API ticket | Pass | 2026-12-16 | Claim 2610080016: the approval job moved the case to `API_CLAIM_APPROVED` (paid 200,000, rejected 0) at 15:17. The next API run set ticket 16 to JD3-Approved with Approved Claim Amount 200000 and Case Approved By STPAI. |

Not in this round: the "All policies except these" mode, the claims group filter, the rejection amounts, the API claim with no images, the API approval job, and separate API and email policy lists.

## Before the tests

- When the customer replies, a Freshdesk automation reopens the ticket (Open). Test 2 needs it.
- `API_CASE_CUSTOMER_EMAIL` is a different address from `INTERNAL_REVIEW_EMAIL`. Test 6 needs it.
- A person with JD3 access can approve claims in IAS staging. Test 7 needs it.
- Each test email goes from the member mailbox to `support@ulinkassist.freshdesk.com`, with the claim documents attached as files, not as links.
- The member in the claim documents exists in IAS staging, so the member check passes (tests 2, 3 and 7).

## Test 1: Email policy list, Only these policies

Setup:

1. Console, System settings, "Email cases: which policies": choose "Only these policies", enter `AYA/YGN/AYH/25000570`, and save.
2. Send three emails:
   - Ticket A (allowed): `AYA SOMPO - Reimbursement Claim Submission [IRRAWADDY GREEN TOWERS LIMITED] [AYA/YGN/AYH/25000570] [Kaung Nyan Linn] CRM:0001032`, with the real claim documents.
   - Ticket B (another policy): the same subject with `[AYA/YGN/AYH/25000571]`.
   - Ticket C (not in the format): `Claim for Kaung Nyan Linn`.
3. Dev has no `FRESHDESK_GROUP_ID`, so intake reads every new ticket of the last 24 hours. Any group is fine for this test.

Run (dev, API on port 3088, `CHANNEL_DRIVER=freshdesk`):

```
curl -X POST http://127.0.0.1:3088/api/jobs/email-intake/run
```

The call returns at once. The run result is in the API server log, in the line `Job email-intake finished`, with `processed` and `skippedPolicyTickets`.

Expected:

- Ticket A becomes a case at `READY_FOR_DOCUMENT_READING`.
- Ticket B is no case. The run result lists it in `skippedPolicyTickets`: "policy AYA/YGN/AYH/25000571 not allowed".
- Ticket C is no case. The run result lists it: "subject not in the claim format".
- Tickets B and C stay in Freshdesk unchanged.

Result (2026-12-15, run at 09:00 UTC): Pass for the policy list.

- Ticket 7 (policy `AYA/YGN/AYH/25000570`) became case `30480361-ea11-4d16-b043-e8587a35cdff`.
- The run log listed ticket 8 as "policy AYA/YGN/AYH/25000571 not allowed" and ticket 9 as "subject not in the claim format (no policy in the second [ ])". Neither became a case.
- The three tickets had no file attachments in Freshdesk. The ticket 7 body had document links, but their download links expired on 2026-11-21 (403). So the case stays at `EMAIL_RECEIVED`, waiting for the customer. This is correct behavior, not a policy list fault.
- Test 2 reuses this case: a reply on ticket 7 with documents attached moves it to `READY_FOR_DOCUMENT_READING`.

## Test 2: Email missing documents

Setup:

1. Reply on ticket 7 from the member mailbox. Attach the claim documents as files, but leave out one required document, for example the invoice.
2. Make sure that LM Studio runs on dev.

Run (dev): the email pipeline, from intake to the Freshdesk ticket update. Claude runs it and reads the case.

Expected before the release:

- The case goes through reading and the member check, then stops at `INCOMPLETE`.
- The request for the missing document is a private note on ticket 7. The customer gets nothing.
- The team email carries the same draft.
- Ticket 7 gets its custom fields: the ticket type and the values from the claim form.

Release: open the case page on the console and release the request.

Expected after the release:

- The customer gets the request as a reply on ticket 7.
- The ticket status changes to JD1-Pending Doc.
- If the customer replies, the Freshdesk automation sets the ticket to Open.
- If the reply carries the missing document, the case goes back to reading.

Result (2026-12-15): a new claim, not a reply on ticket 7. The dev database was emptied before this run.

Before the release (pipeline run `143b5af0`, 09:22 to 09:25 UTC): pass.

- Ticket 10 (`[AYA/YGN/AYH/25000660] [Su Yin Mon]`, two PDF files) became case `c860cafe-25ef-4412-84e0-c63c928a0fd9`.
- Reading and the member check passed. The document check found "No Medical Report(s)" and the delegation letter (the bank account holder U Thiha is not the claimant). The case stops at `DOCUMENTS_REVIEW` (Check before emailing customer), with the request held.
- The customer got only the "Claim received" reply on ticket 10. The request for documents is a private note ("the customer has NOT been asked yet"). The team email went out (`DOCUMENTS_INCOMPLETE`).
- Ticket 10: type Claim Submission, status Open. Custom fields filled: company, policy number, AYASOMPO case number and claim number, claimant, bank name, account holder and number, claim amount 59500, submitted date, dental or vision, member name.

After the release (Review workspace, new release path, 11:26 to 11:37 UTC): the path works, but the decisions landed on the wrong items.

- The save at 11:26 sent the case to the document check through the email review lane. The AI check took about 11 minutes. At 11:37 the case moved to `INCOMPLETE`. Within 5 seconds, the customer got a public reply on ticket 10, the team got a private note, and ticket 10 moved to JD1-Pending Doc. So the release at once and the ticket update work.
- Planned: Mark OK on the delegation letter, Ask the customer on the medical report.
- Saved: Mark OK on "No Medical Report(s)" with the reason "Bank account holder is the claimant's spouse, accepted", and Ask the customer on the delegation letter with the reason "No medical report in the two PDFs". Each reason belongs to the other item.
- Result: the customer was asked only for the delegation letter, and the missing medical report was marked OK.
- Open: find out whether the two decisions were entered on the other cards, or whether the Review workspace attached them to the wrong items. Then run the test again on a new case.

Retest after a reset (12:41 to 12:54 UTC): pass.

- The reset cleared the earlier decisions. The pipeline read the case again and held it at `DOCUMENTS_REVIEW` with the same two items, and a new private note went on ticket 10.
- Saved at 12:45: Mark OK on the delegation letter ("Bank account holder is the claimant's spouse, accepted") and Ask the customer on "No Medical Report(s)". Each decision is on its own item, so the first run was an entry on the other cards, not a fault in the Review workspace.
- At 12:53 the check run by the email review lane moved the case to `INCOMPLETE`. Within 7 seconds, the customer got a reply on ticket 10 that asks only for the medical report, the team got its note, and ticket 10 was set to JD1-Pending Doc.

Customer reply (13:17 UTC): pass.

- The member replied on ticket 10 without files ("I will send the medical report tomorrow").
- The trial's active rule "Automatically reopen tickets when the customer responds" set ticket 10 from JD1-Pending Doc to Open. The rule reopens any ticket that is not Resolved, Closed or Assigned to AI Agent.
- The next pipeline run stored the reply and held a reminder at `DOCUMENTS_REVIEW` (`REMINDER_HELD`), with the team note. The case is back in the Review queue as *Request to send*. Ticket 10 stays Open, because the held status sets no ticket status.

## Test 5: A status that Ops set by hand

Result (2026-12-16): pass.

- Before: the owner set ticket 14 to Pending (status 3) in Freshdesk at 03:20 UTC. The case (`b73b2ae5`, claim 2612150002) is at `CLAIM_CREATED`. Its one `freshdesk-ticket-update` event (2026-12-15 15:37 UTC) says "Freshdesk ticket 14 status set to JD2-Pending Approval".
- Run: email pipeline run `971408ca`, 12:52 to 12:53 UTC. The step `freshdesk-ticket-update` reported `updated: 0, unchanged: 6`.
- After: ticket 14 is still Pending, and its `updated_at` is still 03:20:45 UTC. The case has no new `freshdesk-ticket-update` event.
- The approval job did not run. A move to `CLAIM_APPROVED` is a new case status and sets JD3-Approved by design.
- The run logged the known `pdftoppm failed` error for ticket 12 (case `6b0cbc7b`). It did not affect this test.

## Test 6: API missing documents

Result (2026-12-16): pass.

- First try: AYA-CL-26043772 (claim 2610110032). The first run stopped at `MEMBER_NOT_FOUND`, because the IAS member lookup answered `success: false` with the error "null". A direct lookup a minute later found the member, so it was a short IAS staging failure. The next run passed every document checklist item and revised the claim. No request was held, so no ticket was created.
- Second try: AYA-CL-26043392 (eye claim, claim 2610080016, case `146a7b49`). The member check held the case with `BANK_DETAILS_MISMATCH` (IAS staging has no bank details for this member). The owner marked the bank item OK.
- 13:43 UTC: the document check held "Need to fill treatment date in the eye test record" at `API_DOCUMENTS_REVIEW`. The pipeline created ticket 16: status JD1-Pending Doc, type Claim Submission, source outbound email, the draft as a private note. The customer got nothing. The two team emails created no ticket.
- 13:47 UTC: the owner chose Ask the customer in the Review workspace and corrected the voucher date. The case went to `API_INCOMPLETE`, and IAS claim 2610080016 was revised with suspense (`API_CLAIM_SUSPENDED`). Ticket 16 got a public reply with the same text. The ticket stayed at JD1-Pending Doc. No second ticket.
- Not checked: the member address. `API_CASE_CUSTOMER_EMAIL` was the same as `INTERNAL_REVIEW_EMAIL` on dev, by the owner's choice.
- Ticket 16 has no custom fields. API ticket fields are the next piece of work.

## Test 8: API ticket fields

Result (2026-12-16): pass.

- Before: ticket 16 at JD1-Pending Doc, type Claim Submission, no custom fields. The case (`146a7b49`, claim 2610080016) is at `API_CLAIM_SUSPENDED`.
- Run: API pipeline run `fd2bdc43`, 14:37 UTC. The step `api-freshdesk-ticket-update` reported `updated: 1`.
- After: ticket 16 has 14 fields. Company Name AYAS and Policy Holder Name from the form (IAS holder type individual), policy, AYASOMPO case number AYA-CL-26043392, AYASOMPO claim number, claim number 2610080016, claimant, bank name, account holder and number, claim amount 200000, No of Documents 9 (the console images), Claim Submitted Date 2026-12-16 (the IAS crtDate of the resubmitted claim), Dental or Vision: Vision Claim.
- Empty as expected: Complete Claim Date (the document check never passed), the upload fields, Case Done By and the approval fields.
- The status stayed JD1-Pending Doc. The step recorded "Freshdesk ticket 16 status set to JD1-Pending Doc" for `API_CLAIM_SUSPENDED`, so a status that Ops set later stays.
- The policy number comes from the form (AYA/YGN/AYH/24000001). This IAS claim list row has no `policyRefNo` to compare it with.

## Test 10: API member reply on the ticket

Result (2026-12-16): pass.

- 14:45 UTC: the owner replied on ticket 16 from the test mailbox with a test eye examination record (PNG, marked "TEST DOCUMENT - ULINK DEV ONLY"). Freshdesk set ticket 16 from JD1-Pending Doc to Open.
- 14:46: email pipeline run `f5869086` stored the reply on API case `146a7b49` through the ticket id. No new case was created.
- 14:47: API run `598c1df6`. `api-reply-intake` took the image as a case-page upload, the AI read the claim again (10 pages), and the member check held `BANK_DETAILS_MISMATCH` again.
- 14:51 to 15:00: the owner marked the bank item OK, then two findings that the test image caused (invoice date, clinic name), then corrected Voucher 1 date to 2026-10-08. The new draft for the clinic and date findings went on ticket 16 as a private note, not a new ticket. Documents complete at 15:00.
- 15:00 to 15:07: the upload went to the IAS console and got barcode VSQCG12643. The first claim preparation failed with "IAS member limit balance request failed with status 502" (IAS staging). The next run retried.
- 15:11: API run `bcd5cf13` prepared and revised claim 2610080016 (not STP, documents complete). The API ticket step set ticket 16 to JD2-Pending Approval and added Case Done By STPAI. Complete Claim Date 2026-12-16 came at the 15:00 document pass.

Open points from this test:

- A member reply with a new file makes the AI read the whole claim again. A person's earlier corrections and Mark OK decisions on the same values are lost (here the bank OK and the voucher date), so the reviewer does them again.
- Email intake logs "New attachment(s) arrived on a case already at 'API_CLAIM_SUSPENDED' — not an awaiting-customer status, so not auto-reprocessed" for an API case, but `api-reply-intake` does take the file. The log line is wrong for API cases.
- No of Documents stays 9: a case-page upload is not a console download, by the field rule.

## Test 11: API claim approved by JD3

Result (2026-12-16): pass.

- JD3 approved claim 2610080016 in IAS staging.
- 15:17 UTC: the approval job (`/api/jobs/ias-claim-approval/run`) found the settlement row (`CSR_CC_01_2610080016.pdf`), saved paid 200,000 and rejected 0, and moved the case to `API_CLAIM_APPROVED`.
- 15:17: the next API pipeline run set ticket 16 from JD2-Pending Approval to JD3-Approved, and added Approved Claim Amount 200000 and Case Approved By STPAI. Case Done By STPAI stayed.
- The approval job itself does not call Freshdesk. The ticket follows at the next API pipeline run (every 30 minutes on UAT).

# Round 2: UAT before production (2026-12-31)

This round makes sure that the Freshdesk changes for production work on UAT. The main question is whether Freshdesk accepts our tickets when the production fields are mandatory. Run the tests in order, and update the table after each run.

Environment: UAT API, `CHANNEL_DRIVER=freshdesk`, Freshdesk `ulinkassist.freshdesk.com`, IAS staging, LM Studio.

## Round 2 status

| # | Test | Checks | Status | Date | Result |
|---|------|--------|--------|------|--------|
| 12 | Email, missing documents | LOG Amount 0, Console Barcode NA, JD1-Pending Doc before any upload | In progress | 2026-12-31 | Ticket 43 (Su Yin Mon): intake, reading, member check and the held request are correct. The ticket update failed with status 400, because No of Documents and Case Uploaded By were empty. Fixed: every mandatory field gets a placeholder while it is empty. Waits for the new API build on UAT. |
| 13 | Email, documents complete | The barcode replaces NA, STPAI fields, JD2-Pending Approval | Not run | | |
| 14 | API, request to the member | A new ticket opens with every mandatory field | Pass | 2026-12-31 | AYA-CL-26043766 (claim 2610110035): ticket 42 opened in the group AYA SOMPO with all mandatory fields, then JD1-Pending Doc. Case at `API_CLAIM_SUSPENDED`. Freshdesk accepted the ticket without the Company field. |
| 15 | API, no documents at all | A new ticket opens with placeholders | Not run | | |
| 16 | API, documents complete | Real values replace the placeholders, JD2-Pending Approval | Not run | | |
| 17 | Values that Ops typed | LOG Amount stays, a status set by hand stays | Not run | | |
| 18 | Group and policy filter | Emails that are not claims do not become cases | Not run | | |

Tests 12, 14 and 15 decide the go-live. If Freshdesk refuses one of them, do not enable production.

## Round 2 preparation

1. Release the new API build to UAT (`docs/deployment/RELEASE_GUIDE.md`).
2. Done on 2026-12-31. In Freshdesk UAT, Admin, Ticket Fields, make these nine fields required for agents, as in production: Company Name, Policy Holder Name, Policy Number, Claimant Name, LOG Amount, No of Documents, Claim Amount, Console Barcode, Case Uploaded By. Make Type and Group required too.
3. The group AYA SOMPO exists in Freshdesk UAT (id 68000017411). Upload the UAT `.env` with `FRESHDESK_GROUP_ID=68000017411`.
4. Make sure that the ticket creation rule "AYAS New Incoming Ticket Automation" is active in Freshdesk UAT. It puts each email to the support mailbox in the group AYA SOMPO, as the production rule does for `ayahealthinfo@ayasompo.com`.
5. Keep `API_CASE_CUSTOMER_EMAIL` as it is (owner, 2026-12-31). The ULINK claims team and the developer get each API test email, so tell the team before the tests.
6. Restart the UAT API, because it reads the `.env` only at the start.
7. Console, System settings: make sure that email cases, API cases, the mailbox and "Email the customer for missing documents" are on. Keep "Send API member emails to the member's own address" off, because the sample forms hold real customer addresses.

If a request does not arrive, look at the case history and the API log. The text `Freshdesk POST /tickets/outbound_email failed with status 400` means that Freshdesk refused the new ticket. The text `Freshdesk PUT /tickets/<id> failed with status 400` means that it refused an update.

## Test 12: Email, missing documents

Sample: ticket 10 in `DEMO_CASES.md` (Su Yin Mon, policy `AYA/YGN/AYH/25000660`, case number `AYA-CL-26037381`). It has no medical report.

Steps:

1. Send the claim email from the test mailbox to `support@ulinkassist.freshdesk.com`, with the two PDF files attached.
2. Wait for the email pipeline (every 10 minutes on UAT).
3. Open the case in the Review workspace. Mark the delegation letter OK, ask the customer for the medical report, and save.

Expected:

- After the reading: type Claim Submission, the values from the claim form, LOG Amount `0`, Console Barcode `NA`.
- Before the save: the request is a private note, and the customer got only "Claim received".
- After the save: the customer gets one reply for the medical report, and the ticket is at JD1-Pending Doc.
- The pipeline run shows no error for `freshdesk-ticket-update`.

## Test 13: Email, documents complete

Steps:

1. Reply on the ticket of test 12 from the test mailbox. Attach a medical report for the same patient and visit date.
2. Wait for the pipeline. Decide any open finding in the Review workspace.
3. Wait for the console barcode (about 15 to 30 minutes).

Expected:

- The reply sets the ticket to Open, and no second case is created.
- After the barcode: Console Barcode shows the newest barcode of the case in place of `NA`, and Case Uploaded By is STPAI.
- After the claim creation: Claim Number is filled, Case Done By is STPAI, and the status is JD2-Pending Approval.
- LOG Amount is still `0`.
- After JD3 approves in IAS staging and the approval job runs: JD3-Approved, Approved Claim Amount, Case Approved By STPAI.

If the claim goes STP, it skips JD2-Pending Approval and gets JD3-Approved after the settlement report.

## Test 14: API, request to the member

Sample: `AYA-CL-26043766` (claim `2610110035`). It waits at `API_DOCUMENTS_REVIEW` and has no ticket.

Steps:

1. Open the case in the Review workspace. Ask the customer about the invoice date, and save.

Expected:

- One new ticket opens, and the addresses in `API_CASE_CUSTOMER_EMAIL` get the request.
- Every mandatory field has a value from the first moment: Company Name, Policy Holder Name, Policy Number, Claimant Name, Claim Amount `110000`, No of Documents, LOG Amount `0`, the real Console Barcode, and Case Uploaded By STPAI.
- The case goes to `API_CLAIM_SUSPENDED`, and the ticket goes to JD1-Pending Doc.
- The case history shows `API_EMAIL_SENT`, and no failed `api-email-sender` step.

## Test 15: API, no documents at all

Sample: a new claim in IAS staging with no images in the console.

Steps:

1. Create the claim in IAS staging. Do not upload images.
2. Wait 2 hours (`API_MATERIAL_GRACE_MINUTES` is 120). To save time, set it to 5 on UAT for this test, restart the API, and set it back after the test.
3. At `API_REQUEST_REVIEW`, release the request on the case page.

Expected:

- One new ticket opens, although the claim was not read.
- Company Name, Policy Holder Name, Policy Number, Claimant Name and Console Barcode are `NA`. LOG Amount, Claim Amount and No of Documents are `0`. Case Uploaded By is STPAI. Claim Number and AYASOMPO Case Number have their real values.
- The addresses in `API_CASE_CUSTOMER_EMAIL` get the request.

## Test 16: API, documents complete

Steps:

1. Reply on the ticket of test 15 with the claim documents attached.
2. Wait for the API pipeline (every 30 minutes on UAT). Decide any open finding.

Expected:

- The reply joins the same API case.
- After the reading, the real values replace `NA` and `0` for the names, the policy number and the claim amount. LOG Amount stays `0`.
- After the console barcode: Console Barcode shows the barcode of the upload.
- After the revision: Case Done By is STPAI, and the status is JD2-Pending Approval.
- No of Documents stays `0`, because an upload is not a console download.

## Test 17: Values that Ops typed

Use the ticket of test 13 or 16.

Steps:

1. In Freshdesk, set LOG Amount to `50000` and the status to Pending.
2. Wait for two pipeline runs.

Expected:

- LOG Amount stays `50000`.
- The status stays Pending while the case status does not change. A new case status, for example an approval, sets its own ticket status by design.

## Test 18: Group and policy filter

In production, the group rule goes by the mailbox address. So each email to that mailbox gets the group, also a LOG request or a question. Only the email policy list keeps those emails out. Without a list, such an email becomes a case, and the sender gets the "not recognized" reply.

Steps:

1. Console, System settings, "Email cases: which policies": choose "Only these policies", enter the policies of the go-live, and save.
2. Send one email with the claim subject and a policy on the list.
3. Send one email with the subject `Question about my policy`.
4. In Freshdesk, create one ticket by hand with no claim subject and another group.
5. Wait for the email pipeline.

Expected:

- The first email becomes a case, and its ticket is in the group AYA SOMPO.
- The second email is not a case. The run result lists it as "subject not in the claim format", and the sender gets no reply.
- The third ticket is not a case.

## After round 2

- If all tests pass, make the first production test with one email claim and one API claim, by hand, before you turn on the production cron.
- If Freshdesk refuses a mandatory field on UAT, write down the error, and stop. Then either the code sends that field, or ULINK makes it not required for agents.
- Production has Freshdesk rules that UAT does not have, and UAT cannot test them. For a ticket at JD1-Pending Doc in the group AYA SOMPO, Freshdesk sends the member a reminder after 72, 144 and 216 hours. After 288 hours, it changes the type to Close Case Review and the status to Open. ULINK must confirm that these rules also apply to the tickets of this system.
- Production assigns a ticket to the first agent that replies. That is the agent of the API key, so ULINK must know this name.
- Production also requires the default field Company, as UAT does. The system does not send it.
