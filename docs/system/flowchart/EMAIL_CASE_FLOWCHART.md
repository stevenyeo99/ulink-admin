# Email case flowchart

This chart shows how an email case moves from a claim email in the mailbox to the IAS claim. It shows the pipeline jobs in order, the stops where a person decides, and the emails that go out. The source is `src/ulink-api/modules/pipeline/service.js` (`STEPS`) and the input and output statuses of each email job.

Last checked against the code: 2026-12-30. Published copy: https://claude.ai/artifact/7P9o1eg88DDG3vn28foN43 (private, republish it from this file after each change).

Image: [EMAIL_CASE_FLOWCHART.svg](EMAIL_CASE_FLOWCHART.svg). A Claude Code hook renders it from the chart below after each save of this file (`.claude/hooks/render-api-flowchart.sh`). If you edit the file outside Claude Code, run `.claude/hooks/render-api-flowchart.sh --all`.

When an email job, status, stop, switch or email changes, update this file in the same change. The checklist in `.claude/skills/ulink-pipeline-change/SKILL.md` (step 9) says the same.

## The flow in plain words

This part is for business users. The chart below has the detail.

1. A member emails a claim with the claim form, vouchers and medical documents. The system saves the email and its files. On Freshdesk, a policy list on the System settings page can limit which policies the system takes. The policy number is the second value in square brackets in the subject. A ticket of another policy stays in Freshdesk for Ops.
2. The AI reads every page. After a reply with documents, it reads only the new pages and adds them to the claim. If the email is not a claim that ULINK handles, the system tells the sender to contact customer service. If the AI cannot read the documents well, a person reads them.
3. The member gets an email that says the claim was received.
4. The system checks the member in IAS: the member, the claimant name, the policy, the coverage, the bank details and the balance (the amount, and for Vision also the visits left this year). If something does not match, a person checks the case.
5. The system checks that every required document is there. If documents are missing, the system writes a request with the list, but it does not send it. A person goes through the list in the Review workspace: Mark OK on an item that is fine, and Ask the customer on an item that is really missing. The draft drops an item marked OK at once. The save then sends the request with the asked items only. The member gets the email at once, and the Freshdesk ticket moves to JD1-Pending Doc. When the member replies with the documents, the case starts again from step 2.
6. The system uploads the documents to the IAS console.
7. The system prepares the claim and creates it in IAS.
8. A straight-through claim (STP) needs no person to approve it. For an STP claim, the system gets the settlement report from IAS and emails it to the member. Any other claim waits in IAS as suspended for a JD3 approver. A separate job, run by crontab, asks IAS about these claims. When JD3 approved a claim, the system saves the paid and rejected amounts, and the case shows "Approved in IAS".

## Flow

Blue boxes are pipeline jobs. Orange hexagons are stops that wait for a person. Green boxes are end or waiting states. Purple shapes are emails. A "Team" message is a private note on the Freshdesk ticket when `CHANNEL_DRIVER=freshdesk`, and an email to `INTERNAL_REVIEW_EMAIL` otherwise.

```mermaid
flowchart TD
  classDef job fill:#e8eef7,stroke:#6b7c96,color:#1d2430
  classDef stop fill:#fdecd9,stroke:#c2410c,color:#1d2430
  classDef done fill:#e3f2ea,stroke:#3f8a5f,color:#1d2430
  classDef mail fill:#efe9f8,stroke:#7a5ea8,color:#1d2430

  A[1 · Email intake<br/>mailbox or Freshdesk → files stored<br/>Freshdesk: email policy list<br/>READY_FOR_DOCUMENT_READING]:::job --> C[2 · Claim recognition<br/>AI reads every page]:::job
  C -->|not a claim we handle| NR([NOT_RECOGNIZED]):::done
  NR -.-> E1[/Customer: not recognized,<br/>contact customer service/]:::mail
  C -->|too long / unreadable| MR{{MANUAL_REVIEW}}:::stop
  C -->|new pages added,<br/>member details not changed| E
  C -->|RECOGNIZED| D[3 · Member verification<br/>member, name, policy, bank vs IAS<br/>AI head per voucher + IAS balance<br/>IAS exclusions, policy contract exclusion]:::job
  C -.->|RECOGNIZED| E2[/Customer: claim received/]:::mail
  D -->|mismatch / balance not enough /<br/>same incurred date / possible exclusion| MV{{MEMBER_REVIEW_REQUIRED<br/>rechecked every run}}:::stop
  MV -.-> E3[/Team: member verification hold/]:::mail
  MV -->|override / IAS fixed / Mark OK or Bypass| E
  D -->|AI unsure of a voucher's head| BR{{BENEFIT_REVIEW}}:::stop
  BR -->|person chooses the head| D
  D -->|verified<br/>READY_FOR_DOCUMENT_CHECKING| E[4 · Document checking<br/>checklist + AI confidence]:::job
  E -->|documents missing, amount mismatch<br/>or refund, or a person corrected items| DR{{DOCUMENTS_REVIEW<br/>request held as a draft}}:::stop
  DR -.-> E10[/Team: draft request for review/]:::mail
  DR -->|person releases the request| IN([INCOMPLETE<br/>waits for the customer]):::done
  IN -.-> E4[/Customer: missing documents/]:::mail
  DR -->|override: documents fine| MVD
  E -->|complete, AI unsure, or the reply<br/>differs from the claim| DU{{DOCUMENTS_UNSURE}}:::stop
  DU -->|person confirms| MVD
  E -->|complete| MVD([MEMBER_VERIFIED<br/>checks passed]):::done
  IN -->|customer replies with files| A
  IN -->|customer replies without files:<br/>reminder held| DR
  MVD --> F[5 · Console upload<br/>documents to the IAS console]:::job
  F -->|case number unclear| CN{{CASE_NUMBER_UNCLEAR}}:::stop
  F -->|refused| CU{{CONSOLE_UPLOAD_FAILED}}:::stop
  CN & CU -.-> E6[/Team: console upload issue/]:::mail
  F -->|cl-upload: barcode later| G[6 · Console barcode<br/>waits for the barcode]:::job
  G -->|overdue| CB{{CONSOLE_BARCODE_MISSING<br/>checked again every run}}:::stop
  CB -->|barcode arrives| H
  F -->|folder: DOCUMENTS_UPLOADED| H
  G -->|DOCUMENTS_UPLOADED| H["7 · Claim preparation<br/>benefit, ICD-10 (ULINK rule or AI),<br/>rejections, STP"]:::job
  H -->|balance dropped while waiting| BL{{BALANCE_REVIEW}}:::stop
  BL -->|Bypass with a reason,<br/>or balance enough again| H
  H -->|CLAIM_PAYLOAD_PREPARED| I[8 · Claim creation<br/>POST to IAS]:::job
  I -->|IAS refused| RF{{CLAIM_SUBMIT_FAILED}}:::stop
  RF -.-> E7[/Team: claim submit issue/]:::mail
  I -->|created, not STP| R([CLAIM_CREATED<br/>JD3 approves in IAS]):::done
  R -.-> E8[/Team: claim ready for review/]:::mail
  R --> AP[Claim approval · crontab<br/>IAS settlement row, 5 min old → PAY_AMT, REJ_AMT, CSR]:::job
  AP --> APD([CLAIM_APPROVED]):::done
  APD -.-> E14[/Customer: settlement report/]:::mail
  I -->|created, STP| J[9 · Claim STP<br/>downloads the settlement report]:::job
  J --> CSR([CSR_SENT]):::done
  J -.-> E9[/Customer: settlement report/]:::mail
  classDef lane fill:#e6f4f4,stroke:#2f8f8f,color:#1d2430
  MV & BR & BL & DU & DR -.->|a person's decision| RL[[Review lane<br/>the same jobs, decided cases only<br/>runs at once]]:::lane
  RL -.->|until the next stop, wait or end| D
```

## Where a person decides

| Stop | Why the case waits | What the person can do | Switch |
|------|--------------------|------------------------|--------|
| `MANUAL_REVIEW` | The documents are too long for the AI, or its answer did not match the claim schema. | Read the documents and handle the claim by hand. | None |
| `MEMBER_REVIEW_REQUIRED` | Member, coverage or bank details differ from IAS, the balance is not enough, or the claim can fall under an exclusion. IAS can also already have another claim with the same incurred date, or have only a Thailand zone plan for the member (a claim never uses that plan: fix it in IAS, no override). | Fix in IAS (the case is checked again every run), Mark OK, correct a value, or override. A short balance or a possible exclusion: Bypass with a reason, and the claim then never goes STP. | None |
| `BENEFIT_REVIEW` | The AI was not sure of a voucher's benefit head. | Choose the head. The member check runs again with it. | `holdUnsureBenefit` |
| `DOCUMENTS_REVIEW` | Documents look incomplete, or a person corrected items, or the voucher total differs from the claimed amount, or a voucher is below 0. The case also comes back here when the customer replies without files at `INCOMPLETE`. The request to the customer is held as a draft. The customer was not emailed. | In the Review workspace, decide every item: Mark OK, or Ask the customer. With every failed item decided, the save sends the request at once. Or release the request on the case page (a comment is required). Either way the case goes to `INCOMPLETE`, and the email and the Freshdesk ticket update go out at once. If the documents are fine, override. Or correct a value, for example each voucher amount. | None |
| `DOCUMENTS_UNSURE` | All documents passed, but the AI was unsure about some of them. | Use *Confirm and continue*, or ask for more information. | `holdUnsureDocumentPass` |
| `CASE_NUMBER_UNCLEAR` | The TPA case number on the claim form is not `AYA-CL-` and 8 digits. | Fix the form value, then reset the case. | None |
| `CONSOLE_UPLOAD_FAILED` | The console upload refused the documents. | Fix the cause, then use Try again on the case page. | None |
| `CONSOLE_BARCODE_MISSING` | The documents got no console barcode in time. | Nothing to click: the barcode job checks again every run. If it stays, look in the IAS console. | None |
| `BALANCE_REVIEW` | The member balance dropped while the case waited for its documents. | Bypass with a reason. The claim then never goes STP. The case goes on by itself once the balance is enough. | None |
| `CLAIM_SUBMIT_FAILED` | IAS refused the claim. | Read the reason in the team email and the case history, then fix and retry. | None |

## Rules that are easy to miss

- The email pipeline runs only while email cases are on (*System settings*, `emailCasesEnabled`). With it off, the email pipeline does not run, and new claim emails stay in the mailbox. Replies to API cases are then read by the API pipeline (see `API_CASE_FLOWCHART.md`).
- Some statuses wait for the customer: `INCOMPLETE`, `DOCUMENTS_REVIEW`, `MEMBER_REVIEW_REQUIRED`, `MANUAL_REVIEW` and the early statuses. At these statuses, a customer reply with files sends the case back to `READY_FOR_DOCUMENT_READING`. The AI then reads only the new pages. A reply on a case that already went further is stored, but it does not restart the case.
- Every request to the customer that the system writes waits for a person: the missing-documents list and the reminder after a reply without files. The team notice carries the draft. On Freshdesk, the draft is a private note on the case's ticket, and the release replies to the customer on that ticket. A request that a person writes (*Ask the customer*, *Save and request*) goes out at once. A release, from the Review workspace or the case page, sends the email at once, not on the next pipeline run, and the ticket moves to JD1-Pending Doc. The Review queue lists a held request as *Request to send*.
- *System settings → Email the customer for missing documents* (`emailCustomerForDocuments`, on by default) covers all these requests in both flows. Off: only the email is skipped. The case still goes to `INCOMPLETE`, the case history shows `MISSING_DOCUMENT_EMAIL_NOT_SENT`, and the team asks the customer. A skipped request is not sent later.
- A person's own request lines (reviewer checklist) go to the customer in the same email as the missing documents, so on the same Freshdesk ticket (owner, 2026-12-29). An open line stops a passed check at `DOCUMENTS_UNSURE` until a person marks it done or confirms.
- A person can also ask a new question at `INCOMPLETE`, on the case page or the review page under *Ask for more information* (owner, 2026-12-29). The case stays at `INCOMPLETE`, and the email goes out at once on the same ticket.
- After a customer's reply with documents, or a case-page upload, the AI reads only the new pages (owner, 2026-12-29). This applies when the last check of the case was the document check. After a stop at the member check, the AI reads the whole claim again, because the new documents are there to correct those values. The new values are added to the case: an empty value is filled, and a value behind an open finding is replaced. Staff corrections and *Mark OK* stay, but a *Mark OK* ends when the reply changes a value of that check. The name, NRC, date of birth, policy and bank values are never replaced without a person. If the new pages show another value, or a new voucher, or one dated eye test record for two undated ones, the case waits for a person at `DOCUMENTS_UNSURE` (or at `DOCUMENTS_REVIEW` when documents are missing too), whatever the System settings switch. The finding *The customer's new documents agree with the claim* shows both values: *Mark OK* keeps the claim, or the person revises the value or removes the voucher. If no claim form value and no voucher changed, the case goes straight to the document check, and the balance is asked again at claim preparation. The whole claim is also read again when the AI cannot place a new page, or when the case was first read before 2026-12-29. The bank, claimant and policy values and the values that staff corrected still stay then, but *Mark OK* and voucher corrections end. Page readings are saved beside each document, so old pages are not sent to the AI again.
- After each new reply, the AI compares its text with the items of the last sent request that are still open (owner, 2026-12-29). The case page and the review page show the result per item under *Customer's latest reply*: answered, still needed, not answered or unclear. It is a suggestion: *Accept* on a staff question fills the *Done* form, and the person saves it. The AI closes no item, moves no case and sends no email. An email text never settles a missing document or a payment detail.
- A customer reply without files at `INCOMPLETE` holds the missing documents list again at `DOCUMENTS_REVIEW`, once for each reply. The same list goes out again only when the customer replied since the last request (owner, 2026-12-29), so the release of this reminder always sends.
- On Freshdesk (`CHANNEL_DRIVER=freshdesk`), the team notices of email cases are private notes on the case's ticket. Freshdesk does not email a private note, and the customer never sees it. A case with no ticket (started on IMAP) gets a new outbound ticket to `INTERNAL_REVIEW_EMAIL` instead.
- An email case stops at `INCOMPLETE` while documents are missing. The system creates the IAS claim after the documents are complete. An API case is different: its IAS claim already exists, and missing documents do not stop it.
- Only the AYAS member claim route (`ayas_member_claim`) goes on to the console upload and IAS.
- The console upload uses one of two methods (`CONSOLE_UPLOAD_METHOD`). The folder method makes the barcode at once. The cl-upload method waits for the console to make it, about every 15 minutes.
- Claim preparation decides STP. A never-STP diagnosis, vitamins, an amount over the limit or an open review point makes the claim non-STP. A non-STP claim goes to IAS with `isSuspense=Y`, an STP claim with `isSuspense=N`. JD3 then approves the non-STP claim in IAS.
- The diagnosis code comes from the doctor's note first, then the claim form, then the default R69 (owner, 2026-12-30). For each text, the AI first names codes, and only codes in the IAS list count. If none is in the list or none fits, the ICD-10 search gives the 5 nearest codes. If the claim form clearly gives a code of another ICD-10 category than the note, the diagnosis is an open review point. A sure code from the note can go STP when every other condition is met. The AI summary and the STP line say that it came from the note. If fewer than half of the words that the AI saved as the doctor's note are on the medical pages, the note gives no code (owner, 2026-12-31, `claim-recognition/noteText.js`). The claim form's code is then only a suggestion, and the claim is never STP, so JD3 reads the note.
- A person's decision at a stop marks the case. The email review lane then runs the same jobs at once, on marked cases only.
- The claim approval job (`/api/jobs/ias-claim-approval/run`) is not part of the pipelines: crontab calls it. It asks IAS Get Claim Status for each non-STP claim that waits for JD3. It takes only cases created on or after `CLAIM_APPROVAL_CREATED_FROM` (`.env`). Older cases stay as they are (owner, 2026-12-30). When the claim has its settlement row (`CL_STATUS_FC` with a CSR file), the job saves `PAY_AMT` and `REJ_AMT` on the case. A rejection is `REJ_AMT` above zero. The job counts the row only 5 minutes after IAS made it (`CRT_DATETIME`), so a JD3 correction is read first. If JD3 sets the claim back to pending, the old settlement row no longer counts: the latest status must be `CL_STATUS_FC`, with a CSR file made since then. It then downloads the CSR and emails it to the customer, a full rejection (paid 0) too. IAS also emails the CSR, so the customer can get it twice: ULINK asked for its own email (owner, 2026-12-21).
- Email intake (Freshdesk) filters new claim tickets by the policy list on *System settings → Email cases: which policies* (`emailPolicyRefNos`, `emailPolicyMode`), a list of its own, so API and email can start on different policies. The policy is the second value in square brackets in the ticket subject, for example `[AYA/YGN/AYH/26000002]` in `AYA SOMPO - Reimbursement Claim Submission [COMPANY] [AYA/YGN/AYH/26000002] [Claimant] CRM:0001182`. An empty list means all policies. With *Only these policies*, a ticket of another policy is skipped. With *All policies except these*, a ticket of a listed policy is skipped. While a list is saved, a ticket whose subject has no second bracket value is skipped in both modes. A skipped ticket does not become a case: it stays in Freshdesk for Ops, and the email intake run lists it in `skippedPolicyTickets`. Replies on a ticket that is already a case are always read.
- A claim with two visits: the claim date and each voucher date also pass on the date of another doctor's note, when the AI was sure of that page and it is within 30 days of the medical record date. The claim date also needs a voucher of that day (`document-checking/checklist.js`, `doctorNotesOn`). The finding names the notes found, with their dates and pages (owner, 2026-12-30).
- *System settings → Read the dates on photos a second time* (`readDatesFromPhotos`, off by default). On: each page with a photo or a scan gets one more AI call on the full-size photo, only for its dates (`modules/claim-recognition/pageDates.js`). The extraction uses these dates. If the saved medical record date is not on the photo, the case waits for a person at `DOCUMENTS_UNSURE`, even when `holdUnsureDocumentPass` is off (owner, 2026-12-29). The finding *Medical record date* shows both dates. The same applies when no medical record date was saved, but a photo page that can be the medical record shows the visit date. If a check of the medical record or of the dates failed, that failed check shows what the photo reads, and the person decides there before the customer is asked. If the saved date differs from the claim form, and another medical page shows a date that matches the claim form and a voucher, the failed date check also shows that date and its page. The system never saves it by itself. If the reading fails, the case continues with the page reading alone. Both flows use it.
- When a job fails because IAS, the console or LM Studio does not answer, the case keeps its status. The next pipeline run tries again.

## Close case

A person can close a stuck case on the case page, with a reason (*Close case*, 2026-12-30). A stuck case waits for a person or the customer, or it failed, or it did not move for longer than the pipeline alert limit in *System settings*. A case at `CLAIM_CREATED` can also be closed, because staff can finish its claim in IAS without ULINK. ULINK then does not save the paid amount or send the settlement report, and the page says so. Finished cases (`CLAIM_APPROVED` and `CSR_SENT`) cannot be closed. A case that waits for IAS or the console cannot be closed, because the system checks it every run. While a job runs, the close is refused. The case goes to `CLOSED`. No job moves it and it sends no more emails. Its claim in IAS does not change. *Reopen case* puts it back at the status where it was closed.
