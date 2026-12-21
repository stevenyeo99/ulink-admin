# Freshdesk notes and further-documents drafts

Status: Phases 1 to 3 done (2026-12-14). Phase 4 open.

ULINK requirements (2026-12-14, items 3 and 4 of the Freshdesk list):

- Item 3: every further-documents request is a draft first. A person confirms it on each case, and only then does it go to the member. Email cases and API cases.
- Item 4: internal emails become Freshdesk notes. API cases keep internal emails. An API further-documents request becomes a note on a new ticket.

The reason for item 3: no request goes to a real member unless a person confirmed it.

A private note is staff-only text on a ticket. Freshdesk does not email it, and the member never sees it.

## Rules (owner, 2026-12-14)

| Flow | Message | Today | New |
|---|---|---|---|
| Email case, Freshdesk driver | The 5 internal types: `MEMBER_VERIFY_ISSUE`, `CLAIM_APPROVAL_REVIEW`, `CLAIM_SUBMIT_ISSUE`, `DOCUMENTS_INCOMPLETE`, `CONSOLE_UPLOAD_ISSUE` | Forward of the ticket to `INTERNAL_REVIEW_EMAIL` | Private note on the case's ticket. No email. |
| Email case, IMAP driver | The same 5 types | Email to `INTERNAL_REVIEW_EMAIL` | No change (no ticket) |
| API case | Internal emails | SMTP email to `INTERNAL_REVIEW_EMAIL` | No change. Changed 2026-12-21 (owner): on the Freshdesk driver, once the case has a ticket, a private note on that ticket. No ticket yet, or the IMAP driver: SMTP email as before. |
| Both flows | Further-documents request to the member | Sent at once, unless the AI is unsure and the hold switch is on | Held as a draft. A person releases it in the console. See Phase 2. Changed 2026-12-21 (owner): an API case with no ticket gets no draft ticket, because a new ticket emails the member at once. The draft stays in ULINK, and the release opens the ticket. |

## Phases

| Phase | Work | Status |
|---|---|---|
| 1 | Email cases: internal types become private notes | Done |
| 2 | Every further-documents request waits for a person (both flows, both drivers) | Done |
| 3 | Freshdesk: the draft shows on the ticket as a private note; the release replies on that ticket | Done |
| 4 | Demo on the trial, flowcharts, code review | Open |

## Phase 1: private notes for email cases

The email sender passes `internal: true` for the 5 internal types (`modules/email-sender/service.js`). In `channels/freshdeskChannel.js`, `sendReply` then calls `POST /tickets/{id}/notes` with `private: true` and returns `fd-conv:<note id>`. The note is saved as the outbound message of the case, as the forward was. Intake reads only incoming conversations that are not private, so a note never comes back as a member reply.

The `internal` flag decides, not the recipient. An email to a person in CC who replied last also has a recipient that is not the requester, and it stays a forward.

Known limits:

- A note has no CC. The route CC (`ulink_claim_routes.cc_email`) no longer gets the internal notices of email cases.
- `INTERNAL_REVIEW_EMAIL` must still be set, and the outbound row keeps it as `toAddr`. Nobody is emailed.
- A case with no ticket (started on IMAP) still gets an outbound ticket to the internal address, as before.

## Phase 2: every further-documents request waits for a person

Rule (owner, 2026-12-14): a request that the system writes goes to the member only after a person releases it with the existing console button (`POST /api/cases/:id/release-missing-documents`, comment required). The console already shows the draft text (`modules/case-requests/emailDraft.js`). A request that a person writes (*Ask the customer*, *Save and request*) is already a person's decision, so it goes out as today.

Update (owner, 2026-12-15): the release sends at once. The case page release sends the email and updates the Freshdesk ticket (JD1-Pending Doc) right after the click, under the locks of their pipeline steps. In the Review workspace, *Ask the customer* on every failed item makes the save the release: the email review lane sends the email and then updates the ticket. The draft drops an item marked OK before the save. The Review queue reason for a held request is *Request to send*.

The system writes a request in these places. Each one must hold the request.

| Flow | Source | Today | New |
|---|---|---|---|
| Email | Document checking, `modules/document-checking/service.js` (also after a member reply) | Held at DOCUMENTS_REVIEW only when the AI is unsure and the switch `holdUnsureMissingDocsEmail` is on | Always held at DOCUMENTS_REVIEW |
| Email | No-attachment reminder, `modules/email-intake/service.js` `queueNoAttachmentReminder` | Sent at once | Held |
| API | Document checking, `modules/api-document-checking/service.js` | Held at API_DOCUMENTS_REVIEW only when unsure and the switch is on | Always held at API_DOCUMENTS_REVIEW |
| API | No console images, `modules/api-material-download/service.js` | Sent at once (`NO_DOCUMENTS_EMAIL`) | Held at API_REQUEST_REVIEW |
| API | Reminder after a member reply, `modules/api-reply-intake/service.js` `reminderFor` | Sent at once | Held at API_REQUEST_REVIEW |

The API release reads the held email from the newest step that held one (`HOLDS_REQUEST` in `modules/api-pipeline/caseView.js`).

A held request with no document check (no documents, or a reminder) waits at the new status API_REQUEST_REVIEW. Its one action is the release. The release returns the case to the status that the step saved in `releaseTo`: API_NO_DOCUMENTS or API_CLAIM_SUSPENDED. A member reply with documents at that status is taken as an upload, as at the other waiting statuses.

The email reminder moves the case from INCOMPLETE back to DOCUMENTS_REVIEW. The release sends the reminder and moves the case to INCOMPLETE again. A release always sends, also when the same list went before.

The team email lists why the request waits. When the request is held, it also carries the draft text that the member will get.

The team email (`DOCUMENTS_INCOMPLETE`) stays as it is in both flows, with the held items listed.

Decisions (owner, 2026-12-14):

- A. Reminders are held too. Staff release each reminder.
- B. The switch `holdUnsureMissingDocsEmail` is removed from the settings page and the code.
- C. The API switch `apiSendMissingDocumentsEmail` is removed. A release always sends, so the release button is the one way a request reaches the member.

The two switches live in the settings table, so their removal ships as a migration.

## Phase 3: Freshdesk draft note and release

Freshdesk driver only. The IMAP driver keeps the Phase 2 behavior with no notes.

- Email case: when the hold starts, the draft goes on the case's ticket as a private note. The release replies to the member on the same ticket, as today.
- API case: when the hold starts, the pipeline creates a ticket with `POST /tickets`. The requester is `API_CASE_CUSTOMER_EMAIL`, the status is JD1-Pending Doc (owner, 2026-12-14), and the type is Claim Submission. The source is outbound email, so intake never reads it as a new claim. The description is the email subject, because the member can see it in the Freshdesk portal. The draft goes on it as a private note. The ticket is saved on the case as `fd-ticket:<id>`. The release replies to the member on that ticket.
- A second request on a case that has a ticket becomes a note on that ticket.

How it is built:

- Email case: the team notice (`DOCUMENTS_INCOMPLETE`) carries the draft, and Phase 1 makes it a private note on the ticket. No extra call.
- API case: `api-email-sender` calls `saveDraft` in `channels/freshdeskChannel.js` when a step output has `heldEmail`. A case event `API_DRAFT_SAVED` with the step id makes sure that a retry saves no second draft. The draft is saved as an outbound message with status `draft`. The release then replies on the ticket of that message.

`api-reply-intake` counts member replies from the first request sent to the member (`firstMemberEmailAt`). It reads the sender steps of `MISSING_DOCUMENTS`, so it counts from the released request, not from the draft.

Known limits:

- If the note fails after `POST /tickets`, a retry creates a second ticket.
- Freshdesk must accept source 10 (outbound email) on `POST /tickets`. The Phase 4 demo shows this.
- Freshdesk can email the member when a ticket is created for them. The account setting "New Ticket Created" for the requester must be off (it is off on the trial). The Phase 4 demo must show that the member gets nothing before the release.
- If Freshdesk refuses the draft, the team notice still goes, and the case history shows `API_DRAFT_NOT_SAVED`. The release still sends the request.
- The API team notice for a held request is an SMTP email. API cases keep internal emails.

## Phase log

| Date | Phase | Note |
|---|---|---|
| 2026-12-14 | 1 | Internal types of email cases go as private notes (`reply.internal`). Tests: channel 1 new, full suite passes. |
| 2026-12-14 | 1 review | 2 findings. No change: nobody gets an alert for a note, by the owner's choice (notes, no email alert). Fixed: the `sendReply` comment now says that a case with no ticket still gets an outbound ticket to the internal address. |
| 2026-12-14 | Plan | Owner: item 3 joins this plan. Every further-documents request, email and API, is a draft until a person releases it in the console. API draft ticket status: JD1-Pending Doc. Old Phase 2 (draft ticket only) became Phases 2 and 3. Decisions A to C open. |
| 2026-12-14 | Plan | Decisions A to C (owner): reminders held; both switches removed; a release always sends. |
| 2026-12-14 | 2 and 3 | Built. Every system request waits: email at DOCUMENTS_REVIEW, API at API_DOCUMENTS_REVIEW or the new API_REQUEST_REVIEW. Both switches removed (migration `20261214100000-remove-missing-docs-switches`, run on dev). Team notice carries the draft. Freshdesk `saveDraft` for API cases. Console: switches removed, release button for API_REQUEST_REVIEW. Tests: full suite passes (847). |
| 2026-12-14 | 2 and 3 review | 5 findings, all fixed. The release reads the newest step that holds a request. The console watch reads API_REQUEST_REVIEW. A refused draft never stops the team notice. The draft ticket uses the configured mailbox (`email_config_id`), and the member notification on a new ticket is a Phase 4 check. A release keeps the repeat check: a reminder has its own key, and the same request is not sent twice. Tests: full suite passes (848). |
| 2026-12-14 | 4 demo | Email case: passed (draft note, release by Playwright, public reply on ticket 4). API case: hold and draft ticket passed. The release opened a new ticket, because the customer and the team share one address on dev. Fixed: a team email is known by its subject prefix. A rerun is open. Release button on the case page only. Handoff: `SESSION_HANDOFF_20261214.md`. |
| 2026-12-15 | 4 flowcharts | `API_CASE_FLOWCHART.md` and `EMAIL_CASE_FLOWCHART.md` updated: API_REQUEST_REVIEW, every system request held as a draft and released on the case page, team notices as private notes on Freshdesk, the two removed switches gone. Both svg files rendered, both published copies republished. Open: API rerun, code review. |
| 2026-12-21 | API notes | Owner: an API team notice is a private note on the case's ticket once the case has one (newest outbound `fd-ticket:` message), SMTP otherwise. The settlement report stays on SMTP. `modules/api-email-sender/service.js`, 2 tests. Dev demo open. |
| 2026-12-21 | API notes dev test | Claim 2610080017 (AYA-CL-26043392). The member verification notice went by SMTP (no ticket yet). The `DOCUMENTS_INCOMPLETE` notice was a private note on draft ticket 28. Found: the draft ticket emailed the requester at once, with the subject as the body. Owner: no ticket until the release. A draft is a note only on an existing ticket. The settlement report is a reply on the case ticket if it has one, else SMTP. Ticket 28 to be closed by hand. |
