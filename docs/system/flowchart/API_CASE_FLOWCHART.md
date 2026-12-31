# API case flowchart

This chart shows how an API case moves from the IAS claim list to the IAS revision. It shows the pipeline jobs in order, the stops where a person decides, and the emails that go out. The source is `src/ulink-api/modules/pipeline/service.js` (`API_STEPS`) and the input and output statuses of each `api-*` job.

Last checked against the code: 2026-12-31. Published copy: https://claude.ai/artifact/6wQz6VycRj8e3TgdbvYWWg (private, republish it from this file after each change).

Image: [API_CASE_FLOWCHART.svg](API_CASE_FLOWCHART.svg). A Claude Code hook renders it from the chart below after each save of this file (`.claude/hooks/render-api-flowchart.sh`, which also renders `EMAIL_CASE_FLOWCHART.md`). If you edit the file outside Claude Code, run `.claude/hooks/render-api-flowchart.sh --all`.

When an API job, status, stop, switch or email changes, update this file in the same change. The checklist in `.claude/skills/ulink-pipeline-change/SKILL.md` (step 9) says the same.

## The flow in plain words

This part is for business users. The chart below has the detail.

1. A member's claim is already in IAS. Every run, the system takes the new claims from the IAS claim list.
2. The system downloads the claim's documents from the IAS console. If there are none after 2 hours, the system writes a request to the member. A person reads it and releases it, and then the member gets it.
3. The AI reads every page. After a reply with documents, it reads only the new pages and adds them to the claim.
4. The system checks the member in IAS: the member, the claimant name, the policy, the coverage, the bank details and the balance (the amount, and for Vision also the visits left this year). If something does not match, a person checks the case.
5. The system checks that every required document is there. If documents are missing, the system holds the request with the list as a draft. A person reads it on the case page and releases it. Then the member gets the email, and the claim goes on to IAS as suspended. If a person must check the documents first, the same stop also shows the claim preparation findings (diagnosis code, voucher benefits, vitamins), so the person decides both on one page and saves once. When the member replies with the documents, the system takes them as an upload and checks the case again.
6. The system sends any new documents to the IAS console.
7. The system prepares the claim and revises it in IAS. Missing documents do not stop this step: the claim waits in IAS as suspended until the documents come.
8. A straight-through claim (STP) needs no person to approve it. For an STP claim, the system gets the settlement report from IAS and emails it to the member. Any other claim waits in IAS as suspended for a JD3 approver. A separate job, run by crontab, asks IAS about these claims. When JD3 approved a claim, the system saves the paid and rejected amounts, and the case shows "Approved in IAS".

## Flow

Blue boxes are pipeline jobs. Orange hexagons are stops that wait for a person. Green boxes are end or waiting states. Purple shapes are emails.

```mermaid
flowchart TD
  classDef job fill:#e8eef7,stroke:#6b7c96,color:#1d2430
  classDef stop fill:#fdecd9,stroke:#c2410c,color:#1d2430
  classDef done fill:#e3f2ea,stroke:#3f8a5f,color:#1d2430
  classDef mail fill:#efe9f8,stroke:#7a5ea8,color:#1d2430

  A[1 · Claim intake<br/>IAS claim list → API_RECEIVED<br/>policy list: all, only these<br/>or all except these]:::job --> B[2 · Material download<br/>console images → PDF]:::job
  W[Console watch<br/>new documents for waiting cases]:::job -.->|new console images| B
  B -->|no images after 2 hours| RQ{{API_REQUEST_REVIEW<br/>request held as a draft}}:::stop
  RQ -.-> E11[/Team: draft request for review<br/>Freshdesk: draft note if the case has a ticket/]:::mail
  RQ -->|person releases: no images| ND{{API_NO_DOCUMENTS}}:::stop
  RQ -->|person releases: a reminder| S
  RQ -->|override: the reply is enough| F
  RQ -->|case-page upload| UP
  ND -.-> E1[/Customer: missing documents/]:::mail
  ND -->|case-page upload| UP
  B --> C[3 · Claim recognition<br/>AI reads every page]:::job
  UP[Case-page upload<br/>API_UPLOAD_RECEIVED]:::job -->|only the new pages are read| C
  MRP[Member reply intake<br/>reply files taken as an upload<br/>only while the mailbox is on]:::job -->|new files| UP
  MRP -->|no new files: reminder held| RQ
  MRP -.->|files refused| E10[/Team: member reply not uploaded/]:::mail
  ND -.->|member replies| MRP
  C -->|new pages added,<br/>member details not changed| E
  C -->|too long / unreadable| MR{{API_MANUAL_REVIEW}}:::stop
  C --> D[4 · Member verification<br/>member, name, policy, bank vs IAS<br/>account number length per bank<br/>AI head per voucher + IAS balance<br/>same incurred date in IAS<br/>IAS exclusions judged by meaning<br/>policy contract exclusion]:::job
  D -->|mismatch / account number length /<br/>balance not enough / same incurred date /<br/>possible exclusion| MV{{API_MEMBER_REVIEW_REQUIRED<br/>rechecked every run}}:::stop
  MV -.-> E3[/Team: member verification hold/]:::mail
  MV -->|override / IAS fixed / Mark OK or Bypass| E
  D -->|AI unsure of a voucher's head| BR{{API_BENEFIT_REVIEW}}:::stop
  BR -->|person chooses the head| D
  D -->|verified| E[5 · Document checking<br/>checklist + AI confidence]:::job
  E -->|complete, AI unsure, or the reply<br/>differs from the claim| DU{{API_DOCUMENTS_UNSURE<br/>+ claim preparation preview}}:::stop
  DU -->|person confirms| F
  E -->|documents missing, amount mismatch<br/>with another finding, or a person corrected items| DR{{API_DOCUMENTS_REVIEW<br/>request held as a draft<br/>+ claim preparation preview}}:::stop
  DR -.-> E4[/Team: draft request for review<br/>Freshdesk: draft note if the case has a ticket/]:::mail
  DR -->|person releases the request<br/>API_INCOMPLETE| F
  DR -.->|release| E9[/Customer: missing documents/]:::mail
  DR -->|case-page upload| UP
  DR -->|override: documents fine| F
  E -->|complete| F[6 · Console upload<br/>case-page uploads to IAS console]:::job
  F -->|uploads sent| G[7 · Console barcode<br/>waits for barcodes]:::job
  F -->|failed| CU{{API_CONSOLE_UPLOAD_FAILED}}:::stop
  CU -->|retry from the case page| F
  G -->|overdue| CB{{API_CONSOLE_BARCODE_MISSING<br/>checked again every run}}:::stop
  CB -->|barcode arrives| H
  F -->|no uploads| H
  G --> H["8 · Claim preparation<br/>benefit, then ICD-10 (ULINK rule or AI),<br/>rejections, STP, suspense"]:::job
  H -->|AI unsure of diagnosis,<br/>benefit or vitamins,<br/>or only an amount mismatch| PR{{API_PREPARATION_REVIEW}}:::stop
  H -->|balance dropped while waiting<br/>new shortage| BL{{API_BALANCE_REVIEW}}:::stop
  BL -->|Bypass with a reason,<br/>or balance enough again| H
  PR -->|person chooses| H
  PR -->|choices + corrections, one save| E
  H --> I[9 · Claim revision<br/>POST to IAS]:::job
  I -->|documents missing<br/>isSuspense=Y| S([API_CLAIM_SUSPENDED<br/>waits for the customer]):::done
  S -.-> E5[/Team: documents incomplete/]:::mail
  S -.->|new documents| W
  S -->|case-page upload| UP
  S -.->|member replies| MRP
  W -->|older upload not in<br/>the console in time| UNC{{API_UPLOAD_NOT_IN_CONSOLE}}:::stop
  I -->|complete, not STP| R([API_CLAIM_REVISED<br/>JD3 approves in IAS]):::done
  R -.-> E6[/Team: claim ready for review/]:::mail
  R --> AP[Claim approval · crontab<br/>IAS settlement row, 5 min old → PAY_AMT, REJ_AMT, CSR]:::job
  AP --> APD([API_CLAIM_APPROVED]):::done
  APD -.-> E14[/Customer: settlement report/]:::mail
  I -->|IAS refused| RF{{API_CLAIM_REVISION_FAILED}}:::stop
  RF -.-> E7[/Team: claim submit issue/]:::mail
  I -->|complete, STP| AW([API_AWAITING_CSR<br/>waits for the settlement report]):::done
  AW --> J[10 · Claim STP<br/>downloads the settlement report]:::job
  J --> CSR([API_CSR_SENT]):::done
  J -.-> E8[/Customer: settlement report/]:::mail
  classDef lane fill:#e6f4f4,stroke:#2f8f8f,color:#1d2430
  MV & BR & BL & DU & DR & PR & RQ -.->|a person's decision| RL[[Review lane<br/>the same jobs, decided cases only<br/>runs at once, retry cron every 3 min]]:::lane
  RL -.->|until the next stop, wait or end| D
```

## Where a person decides

| Stop | Why the case waits | What the person can do | Switch |
|---|---|---|---|
| `API_REQUEST_REVIEW` | A request to the customer waits for a person: the IAS console had no images 2 hours after the claim came, or the customer replied without new documents. | Read the draft, then release it on the case page or the review page (a comment is required). The case goes back to `API_NO_DOCUMENTS` or `API_CLAIM_SUSPENDED`. Or upload on the case page. After a reply without new documents to a suspended claim, a person can also override if the reply is enough: the claim is revised without suspense. | None |
| `API_NO_DOCUMENTS` | The IAS console has no images for the claim, and a person released the request to the customer. | Upload on the case page, or wait. Console watch checks every run. | None |
| `API_MANUAL_REVIEW` | The documents are too long for the AI, or its answer did not match the claim schema. | Handle the claim by hand. | None |
| `API_BENEFIT_REVIEW` | The AI was not sure of a voucher's benefit head (switch `holdUnsureBenefit`). | Choose the head from the member's plan on the *Choose the benefit* panel, and correct a misread amount. The member check runs again and checks the balance. | None |
| `API_BALANCE_REVIEW` | The member balance dropped while the case waited for its documents: a voucher no longer fits. | Bypass with a reason (the only action). The revision is then prepared and never goes STP. Asked again every run: goes on by itself once the balance is enough. | None |
| `API_MEMBER_REVIEW_REQUIRED` | Member or policy details differ from IAS, or the claimant name on the claim form differs from the IAS member name (`member:name`, `MBR_LAST_NAME`; titles, capitals and spaces do not count, and the AI accepts another spelling), or the NRC / passport on the claim form is not the member of the IAS claim (`member:ref_no`, the claim list `mbrRefNo`), or the IAS balance is not enough for a voucher (`member:balance`), or IAS already has another claim with the same incurred date (`member:same_date_claim`, any status), or the claim may fall under a member or policy exclusion in IAS (`member:exclusion`) or a policy contract clause (`member:contract_exclusion`), or the account number on the claim form has the wrong number of digits for its bank (`member:bank_number`: AYA 11, CB 16, KBZ 17, YOMA 15, UAB 15 or 16), or IAS has only a Thailand zone plan for the member (`THAILAND_PLAN_ONLY`: a claim never uses that plan; fix it in IAS, no override). | A bank difference is a warning only and never holds the case. Fix IAS (rechecked every run), Mark OK, correct a value, or override. A short balance or a possible exclusion in IAS: Bypass with a reason only, and the claim then never goes STP. A contract exclusion: *Does not apply* (STP stays possible) or *Let it go on* (never STP). An account number length: Mark OK when the number is right, or correct it (checked again). | None |
| `API_DOCUMENTS_UNSURE` | The documents are complete, but the AI was unsure of an item. A reviewer's open request line also holds the case here, even when the switch is off. | Use the `Confirm and continue` button, or correct a value. The review page shows the claim preparation findings under the document findings, from a preview that sends nothing to IAS. The reviewer decides both and saves once: the claim choices are kept, then the document decisions move the case. Found vitamins are decided only in the claim part, as the manual rejection. Claim preparation then uses the choices and does not stop again for them. | `holdUnsureDocumentPass` |
| `API_DOCUMENTS_REVIEW` | Documents are missing and the AI was unsure, or a person corrected items. If the amount check fails together with another finding, the case always stops here. An amount check that fails alone goes on to claim preparation. | Documents are missing: release the request on the case page (a comment is required). The customer gets it, and the revision goes on as suspended. Documents are fine: override. Or correct a value, for example each voucher amount. The review page shows the claim preparation findings under the document findings, from a preview that sends nothing to IAS. The reviewer decides both and saves once: the claim choices are kept, then the document decisions move the case. Found vitamins are decided only in the claim part, as the manual rejection. Claim preparation then uses the choices and does not stop again for them. | None |
| `API_CONSOLE_UPLOAD_FAILED` | Case-page uploads did not reach the IAS console. | Retry from the case page. | None |
| `API_CONSOLE_BARCODE_MISSING` | Case-page uploads got no barcode in time. | Nothing to click: the barcode job checks again every run and continues when the barcode arrives. If it stays, look in the IAS console. | None |
| `API_UPLOAD_NOT_IN_CONSOLE` | Older cases only: an upload from the case page did not appear in the IAS console in time. | Look in the IAS console. Console watch keeps checking every run. | None |
| `API_PREPARATION_REVIEW` | The AI was unsure of the diagnosis code, a voucher's benefit, or its vitamins. It also stops when the text saved as the doctor's note is not on the medical pages (`claim-recognition/noteText.js`): a person reads the note and chooses the code. The stops for the diagnosis happen only while `holdUnsureDiagnosis` is on. Also, the amount check failed alone: the voucher total differs from the claimed amount, or a voucher is below 0. | Choose. With corrections, one save sends both, and the case is checked again first. For the amount check, correct each voucher amount or the claimed amount, or mark the check OK. No customer email goes out from this stop. Add your own request lines on the case page: the case stays here, the revision then goes with `isSuspense=Y`, and the customer is asked for the lines after it. | `holdUnsureDiagnosis`, `holdUnsureBenefit`, `holdUnsureVitamin` |
| `API_CLAIM_REVISION_FAILED` | IAS refused the revision. | Retry from the case page. | None |

## Rules that are easy to miss

- A case-page upload is possible at `API_NO_DOCUMENTS`, `API_CLAIM_SUSPENDED`, `API_DOCUMENTS_REVIEW`, `API_DOCUMENTS_UNSURE` and `API_REQUEST_REVIEW`. The case goes to `API_UPLOAD_RECEIVED`, and the AI reads the new pages at once. Console upload then sends the files to the IAS console before the revision.
- A person can add their own request lines (reviewer checklist) at `API_DOCUMENTS_REVIEW` and `API_DOCUMENTS_UNSURE`, where the case then waits for documents, and at `API_PREPARATION_REVIEW`, where the case stays. An open line counts as a missing document: the revision goes with `isSuspense=Y`, never STP, and the team email lists the line. The lines go to the customer in the same email as the missing documents, so on the same Freshdesk ticket (owner, 2026-12-29). A line added at `API_PREPARATION_REVIEW` goes out with the suspended revision. A list that was already sent is not sent again, unless the customer replied or a person uploaded documents since. A question that was closed and asked again always goes out.
- A person can also ask a new question while the case waits for the customer, on the case page or the review page under *Ask for more information* (owner, 2026-12-29). At `API_CLAIM_SUSPENDED`, the question goes out on the same Freshdesk ticket and the claim is revised again with `isSuspense=Y`. At `API_REQUEST_REVIEW` after a reply with no new file, it does the same, and the new request replaces the held reminder. At `API_NO_DOCUMENTS`, or at `API_REQUEST_REVIEW` with no documents, the email has the no-documents line and the question, the case waits at `API_NO_DOCUMENTS`, and IAS is not called. After the claim went to JD3, no question is possible.
- After a customer's reply with documents, or a case-page upload, the AI reads only the new pages (owner, 2026-12-29). This applies when the last check of the case was the document check. After a stop at the member check, the AI reads the whole claim again, because the new documents are there to correct those values. The new values are added to the case: an empty value is filled, and a value behind an open finding is replaced. Staff corrections and *Mark OK* stay, but a *Mark OK* ends when the reply changes a value of that check. The name, NRC, date of birth, policy and bank values are never replaced without a person. If the new pages show another value, or a new voucher, or one dated eye test record for two undated ones, the case waits for a person at `API_DOCUMENTS_UNSURE` (or at `API_DOCUMENTS_REVIEW` when documents are missing too), whatever the System settings switch. The finding *The customer's new documents agree with the claim* shows both values: *Mark OK* keeps the claim, or the person revises the value or removes the voucher. If no claim form value and no voucher changed, the case goes straight to the document check, and the balance is asked again at claim preparation. The whole claim is also read again when the AI cannot place a new page. The bank, claimant and policy values and the values that staff corrected still stay then, but *Mark OK* and voucher corrections end. Page readings are saved beside each document, so old pages are not sent to the AI again.
- After each new reply, the AI compares its text with the items of the last sent request that are still open (owner, 2026-12-29). The case page and the review page show the result per item under *Customer's latest reply*: answered, still needed, not answered or unclear. It is a suggestion: *Accept* on a staff question fills the *Done* form, and the person saves it. The AI closes no item, moves no case and sends no email. An email text never settles a missing document or a payment detail.
- At `API_CLAIM_SUSPENDED`, a person can use *Override and continue* when nothing more is needed from the customer (owner, 2026-12-29). Open request lines are then marked done, and the claim is revised again as complete. An override of the document check counts only until the documents are checked again. A request that still waits to go out is then not sent.
- Claim preparation picks the benefits first, then the diagnosis. A person's choice wins. Otherwise a decided benefit sets the code by a ULINK rule (`ias-claim-preparation/diagnosisRules.js`): DT Z01.2, VS Z46.0, OP/VACC Z24, IP/MAT Z34, with no AI and no stop. MAT/NDEL lets the AI pick only O80 or O82, and an unsure pick stops at `API_PREPARATION_REVIEW`. For any other claim, the doctor's note (`medical_record.diagnosis_or_treatment`) comes first, then the claim form, then the default R69 (owner, 2026-12-30). For each text, the AI first names up to 3 ICD-10 codes. It picks among the codes that are in the IAS list. If none is in the list or none fits, it picks from the 5 nearest codes of the ICD-10 search. If the claim form clearly gives a code of another ICD-10 category than the note, or the AI is unsure of the code, the case stops at `API_PREPARATION_REVIEW` only while `holdUnsureDiagnosis` is on. With the switch off, the AI's code goes to IAS with no stop. The AI's doubt about a code never blocks STP (owner, 2026-12-31): the never-STP diagnosis list decides, and it also sees the claim form's code. If no code is found (R69), the claim is not STP. The AI summary and the STP line say that the code came from the doctor's note, and show what the note says. IAS then gets the note's main diagnosis or symptom (for example "fever") as the diagnosis description, not the claim form text. The same rule applies to email cases.
- An STP claim waits at `API_AWAITING_CSR` until IAS has the settlement report. Claim STP checks every run.
- Claim preparation decides STP, and STP never stops the revision. A never-STP diagnosis (ULINK's chronic list, R69), vitamins, an amount over the limit or an open review point sends the claim as non-STP. A check that can stop a case and was switched off does the same. JD3 then approves it in IAS.
- Missing documents never stop the revision. The revision goes with `isSuspense=Y`, and a suspended claim is never STP. When the documents are complete, the next revision of an STP claim sends `isSuspense=N`, and IAS lifts the suspense. A non-STP claim with complete documents also goes with `isSuspense=Y`, but the case goes to JD3 and does not wait for documents.
- Every request to the customer that the system writes waits for a person: no images, documents missing, and the reminder after a reply without new documents. The team email carries the draft. The release is the only way such a request reaches the customer. A release sends, unless the same list already went out and the customer did not answer since. A request that a person writes (*Ask the customer*, *Save and request*) goes out at once.
- *System settings → Email the customer for missing documents* (`emailCustomerForDocuments`, on by default) covers all these requests in both flows. Off: only the email is skipped. The case moves on as usual, no Freshdesk ticket is opened, the case history shows `API_EMAIL_NOT_SENT`, and the team asks the customer. A skipped request is not sent later.
- On Freshdesk (`CHANNEL_DRIVER=freshdesk`), the system never opens a ticket for a draft, because a new ticket emails the member at once. If the case has a ticket, the held request is a private note on it. If not, the draft stays in ULINK, and the release sends the real request as the first email, which opens the ticket. If Freshdesk refuses the draft, the case history shows `API_DRAFT_NOT_SAVED`, and the team email and the release still work.
- The member's address follows *System settings → Send API member emails to the member's own address* (`apiMemberOwnEmail`, off by default). Off: every member email goes to `API_CASE_CUSTOMER_EMAIL`. On: the address on the claim form, else the IAS member address, else `API_CASE_CUSTOMER_EMAIL` (the case history shows `API_MEMBER_EMAIL_DEFAULT`). Once a member address is used, the case keeps it.
- An API case with a Freshdesk ticket shows its progress there. The step `api-freshdesk-ticket-update` runs at the end of each API pipeline run and after the API review lane sends its emails. It sets the type Claim Submission and the custom fields once the claim is read. It sets the ticket status once each time the case reaches `API_INCOMPLETE` or `API_CLAIM_SUSPENDED` (JD1-Pending Doc), `API_CLAIM_REVISED` (JD2-Pending Approval), or `API_CSR_SENT` or `API_CLAIM_APPROVED` (JD3-Approved). If IAS paid 0, the status is JD3-Rejected. A case with no ticket gets no update. The rules are in `docs/imp/CR/SYSTEM_6/freshdesk/API_TICKET_PLAN.md`.
- A correction sends the case back to the document check. A correction of a value that the member check compares with IAS sends it back to the member check. A correction of the diagnosis or the treatment does the same. The claim preparation choices of a person stay for the next run.
- A person's decision at a stop (Mark OK, Revise, Ask the customer, override, a choice, an upload) marks the case. The API review lane (`api-review-pipeline`) then runs the same jobs at once, on marked cases only. The existing pipeline skips them. The case shows on the *Reviewed* page, not in the Review queue, and is read-only until its next stop, wait or end. After 30 minutes the existing pipeline takes it back. On the review page, every failed or unsure finding needs a decision with a reason before the save.
- The member check finds the member in IAS by the NRC that the AI reads from the claim form. If IAS finds no member, the system asks once more with `mbrRefNo` from the IAS claim list. The balance check asks IAS by the policy ref no. If IAS returns no balance, the system asks once more by the policy no (`POCY_NO`).
- A super admin can switch a check off on *Admin → AI checklist* (with a reason). The member check and the document check skip it in both flows, and the case shows the line as *Turned off*, never a pass. A switched-off check adds no stop and sends no email. Four checks are locked on: member found, coverage active, member balance, voucher attached. A bank difference from IAS is a warning only: the case goes on, and STP stays possible, because the IAS claim pays to the IAS account.
- Claim intake filters claims by the policy list on *System settings → API cases: which policies* (`apiPolicyRefNos`). An empty list means all policies. With *Only these policies*, claims of other policies are skipped. With *All policies except these* (`apiPolicyMode` = `exclude`), claims of the listed policies are skipped. A skipped claim does not become a case, and it is counted as `skippedPolicy` in the run summary. A claim row with no `policyRefNo` is kept. IAS does not send `policyRefNo` on the claim list yet, so the filter has no effect until it does. Email cases have a list of their own (*Email cases: which policies*, see `EMAIL_CASE_FLOWCHART.md`).
- *System settings → Email the team about API cases* (`emailTeamForApiCases`, off by default). Off: a team notice with the AI summary goes only on the case's Freshdesk ticket, as a private note. A case with no ticket sends none: the summary is on the case page and in IAS (`AiSummaryRemark`). On: a case with no ticket sends it by SMTP. Everywhere on this page, "team email" follows this setting.
- A claim with two visits: the claim date and each voucher date also pass on the date of another doctor's note, when the AI was sure of that page and it is within 30 days of the medical record date. The claim date also needs a voucher of that day (`document-checking/checklist.js`, `doctorNotesOn`). The finding names the notes found, with their dates and pages (owner, 2026-12-30).
- *System settings → Read the dates on photos a second time* (`readDatesFromPhotos`, off by default). On: each page with a photo or a scan gets one more AI call on the full-size photo, only for its dates (`modules/claim-recognition/pageDates.js`). The extraction uses these dates. If the saved medical record date is not on the photo, the case waits for a person at `API_DOCUMENTS_UNSURE`, even when `holdUnsureDocumentPass` is off (owner, 2026-12-29). The finding *Medical record date* shows both dates. The same applies when no medical record date was saved, but a photo page that can be the medical record shows the visit date. If a check of the medical record or of the dates failed, that failed check shows what the photo reads, and the person decides there before the customer is asked. A case with only an amount difference also waits at `API_DOCUMENTS_REVIEW` when this date is doubtful. If the saved date differs from the claim form, and another medical page shows a date that matches the claim form and a voucher, the failed date check also shows that date and its page. The system never saves it by itself. If the reading fails, the case continues with the page reading alone. Both flows use it.
- Team emails and the settlement report never open a Freshdesk ticket. On Freshdesk, if the case has a ticket, a team email is a private note on it, and the settlement report is a reply to the member on it. Otherwise both go by SMTP: team emails (only when switched on) to `INTERNAL_REVIEW_EMAIL`, the settlement report to the member. Other member emails go through the channel. On Freshdesk, the first member email creates the case's ticket, and later member emails reply in it.
- While the mailbox is on, member reply intake (`api-reply-intake`) reads the member's email replies at the case-page upload statuses. It reads only replies that came after the first released request to the member (`MISSING_DOCUMENTS`). A reply with new files is taken as a case-page upload, but it waits for the normal pipeline run, not the review lane. A reply with no new file holds the missing documents list again at `API_REQUEST_REVIEW`. If the upload refuses the files (wrong type, more than 10 files, more than 20 MB), the case keeps waiting and the team gets an email. When the mailbox is off or not set up, the step is skipped. While email cases are off, the API pipeline also reads the mailbox (`api-mailbox-replies`, replies-only, under the `email-intake` lock) before this step. It stores only replies that join an API case. Every other email stays for the email pipeline.
- The claim approval job (`/api/jobs/ias-claim-approval/run`) is not part of the pipelines: crontab calls it. It asks IAS Get Claim Status for each non-STP claim that waits for JD3. It takes only cases created on or after `CLAIM_APPROVAL_CREATED_FROM` (`.env`). Older cases stay as they are (owner, 2026-12-30). When the claim has its settlement row (`CL_STATUS_FC` with a CSR file), the job saves `PAY_AMT` and `REJ_AMT` on the case. A rejection is `REJ_AMT` above zero. The job counts the row only 5 minutes after IAS made it (`CRT_DATETIME`), so a JD3 correction is read first. If JD3 sets the claim back to pending, the old settlement row no longer counts: the latest status must be `CL_STATUS_FC`, with a CSR file made since then. It then downloads the CSR and emails it to the customer, a full rejection (paid 0) too. IAS also emails the CSR, so the customer can get it twice: ULINK asked for its own email (owner, 2026-12-21).
- When a job fails because IAS, the console or LM Studio does not answer, the case keeps its status. The next pipeline run tries again.

## Close case

A person can close a stuck case on the case page, with a reason (*Close case*, 2026-12-30). A stuck case waits for a person or the customer, or it failed, or it did not move for longer than the pipeline alert limit in *System settings*. A case at `API_CLAIM_REVISED` can also be closed, because staff can finish its claim in IAS without ULINK. ULINK then does not save the paid amount or send the settlement report, and the page says so. Finished cases (`API_CLAIM_APPROVED` and `API_CSR_SENT`) cannot be closed. A case that waits for IAS or the console cannot be closed, because the system checks it every run. While a job runs, the close is refused. The case goes to `API_CLOSED`. No job moves it and it sends no more emails. Its claim in IAS does not change. *Reopen case* puts it back at the status where it was closed.
