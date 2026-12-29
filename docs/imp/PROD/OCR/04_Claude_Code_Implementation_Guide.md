# 4. Claude Code implementation guide for Email and API OCR

**Handoff for Claude Opus · 2026-12-29 · Proposed work**

## Start here

Paste this into Claude Code from the repository root.

> Read `docs/imp/PROD/OCR/04_Claude_Code_Implementation_Guide.md` and the repository instructions. Trace both recognition jobs through document checking and claim preparation. Start with the read-only investigation in Phase 0. Report what already works, where the first error occurs, which evidence is missing, and the smallest proposed change with its tests. Follow CLAUDE.md and get my confirmation before editing. Implement only the approved scope. Keep real claims, outbound actions and production decisions untouched during evaluation.

This guide sets the priorities for the five issues reported after the original review. Use [current architecture](01_Current_Architecture.md) for the flow, [proposed improvements](02_OCR_Architecture_Improvement.md) for design options, [the phased plan](03_OCR_Implementation_Plan.md) for the scorecard and rollout, and [the earlier date proposal](../Hybrid_OCR_Architecture.md) for handwritten date examples. Defer full invoice line extraction and new OCR engines unless the evidence calls for them.

## Outcome to demonstrate

Given a claim with an initial consultation and a subsequent visit, a reviewer should be able to identify **what the doctor wrote on each visit, how it was translated, which date belongs to each service and which voucher supports it**. Show the source page and reason for uncertain or conflicting readings. Keep a planned return date separate from evidence of an actual visit.

| Reported issue | What to establish first | Desired result |
|---|---|---|
| Myanmar to English | Was the Myanmar source already wrong before translation? | Original wording, English meaning and separate uncertainty for each |
| Medical and invoice dates | Was a digit missed, the wrong date selected or day/month swapped? | Raw date, role, supported normalized date and source per document |
| Doctor's notes | Was the note omitted, or did the dedicated follow-up call never run? | Capture readable clinical notes for each documented visit, including visits without a lab voucher |
| Diagnosis from the medical record | Was the diagnosis unreadable, lost in extraction or bypassed during ICD-10 selection? | Explicit diagnosis separated from symptoms, treatment and claimant-reported illness |
| Multiple visits | Were pages missed, vouchers merged or dates compared against the wrong visit? | Link each supported voucher to its visit once and explain unresolved matches |

## Phase 0 — Trace before changing behavior

Read [CLAUDE.md](../../../../CLAUDE.md), [domain terms](../../../../CONTEXT.md), [claim flow](../../CLAIM_FLOW_END_TO_END.md), [operations](../../../../OPERATIONS.md), [design](../../../../DESIGN.md) and [backlog](../../../../BACKLOG.md). Apply the [pipeline change checklist](../../../../.claude/skills/ulink-pipeline-change/SKILL.md) when changing jobs, statuses, emails, settings or migrations. Recheck current code on the implementation branch.

All module paths below are relative to [src/ulink-api/modules](../../../../src/ulink-api/modules/).

| Inspect | Existing behavior to preserve or account for |
|---|---|
| `claim-recognition/service.js`, `api-claim-recognition/service.js` | Both call `transcribePages`, `pushPage` and `extractFields`. Email routes from primary transcripts and inbound context. API has a fixed route and separate step output. Both reread earlier documents on resubmission. |
| `claim-recognition/rasterize.js`, `llmClient.js`, `burmeseOcr.js`, `sidewaysPage.js` | Page images are temporary. The reader accepts nonempty text even on a length cutoff. Burmese OCR depends on Myanmar script in the first reading. Check actual Poppler, Tesseract and language data availability in each runtime. |
| `claim-recognition/prompts/extract-fields.md`, `service.js` | Main extraction chooses one primary record and a page inventory. The heading-based fallback reassesses text and preserves the original diagnosis. Voucher merging occurs during extraction. |
| `claim-recognition/doctorFollowUp.js`, `document-checking/labFollowUp.js` | The dedicated note call runs for a lab voucher with a known date different from the record date. The checklist uses the presence of `doctor_note` or a follow-up period to decide whether a follow-up assessment ran. |
| `document-checking/checklist.js`, [multi-visit tests](../../../../src/ulink-api/tests/multiVisitDate.test.js) | An invoice can already match a trusted doctor's page on its own date within 30 days of the primary record. This is a date check. It does not authorize settlement of multiple visits. |
| `ias-claim-preparation/medicalTranslation.js`, `service.js`, `api-claim-preparation/service.js` | Form illness and treatment are translated for English decisions. Medical-record diagnosis selection is conditional on a default or vague form pick such as R69 or R53, with rule and reviewer protections. API reuses the builder. |
| `ias-claim-preparation/payloadBuilder.js` | Both incur dates currently use the appointment date. Verify actual Email create and API revision mapping before proposing any change. |

Start with 20–30 authorized, de-identified problem cases if available, plus known-good controls from both sources. Include Burmese handwriting, typed text, mixed scripts, two visits and replies. Keep examples from the same claim together. For each failure compare the original page, primary and supplementary text, structured extraction, translation, checklist and selected diagnosis. Record the first wrong or missing value. Distinguish unavailable evidence from a model error. If samples are unavailable, use synthetic fixtures for code behavior and report accuracy as unmeasured.

## Phase 1 — Make the shared page reading dependable

1. Add a failing test for a nonempty response ending with `finish_reason=length`. Bound retries for primary readings. If still incomplete, use the existing source-specific manual reading path before routing or extraction. Both jobs transcribe before their current claim-length handlers. Cover both boundaries. Preserve transient failure retries and optional-reading fallback.
2. Establish a source reference using the existing document or attachment ID, page number and region where needed. Keep existing display labels. Two replies may have identical filenames. A rotated reading or crop is evidence for the same page.
3. Choose the smallest viable way to access original pixels. Read during page processing before cleanup, or render only selected pages again from stored originals. Avoid retaining an entire claim's image buffers. Keep temporary file cleanup on success and failure.
4. Compare original and selectively enhanced pages. Test a page where the primary transcript misses Myanmar script entirely. Keep the current model and global DPI for the baseline.

## Phase 2 — Read clinical evidence and dates per visit

- Identify clinical content from the page itself, including standalone notes without a standard heading. Capture every relevant note, even without a lab voucher. Reuse good readings. For uncertain fields, make a bounded visual reread using the original image or a crop with surrounding labels and the transcript.
- **Keep general clinical notes separate from the existing lab follow-up verdict.** Filling `medical_record.doctor_note` indiscriminately can change the checklist. Test that a general note alone never clears an off-date lab or consultation voucher.
- Retain the raw Myanmar wording and translate readable medical content separately. Preserve mixed English terms, negation and uncertainty. Track translation confidence and source readability independently. Never invent a diagnosis from a drug, symptom or test order.
- Collect raw dates with their roles. Distinguish visit, planned return, service, payment and print dates. Normalize valid, unambiguous values in code. Preserve alternatives for ambiguous digits and day/month order. Never copy a missing date from another document.
- Keep the source page, reason and confidence alongside each proposed value. Preserve the current primary `medical_record`, `invoices.items[]`, `document_list` and reviewer corrections. Evaluate additional visit evidence offline first. Verify route schema compatibility before adding persisted fields.

## Phase 3 — Associate visits and compare decisions

Group documented encounters using actual visit evidence. A date alone cannot establish that services were related. Consider patient, provider, clinical context and explicit links. Distinguish separate visits on the same day from multiple pages of one visit. Leave conflicting matches unresolved.

Match vouchers by service date and supporting evidence. Preserve different consultation dates even at the same price. Verify that duplicate scans, changed page order, voucher removal and resubmissions do not duplicate amounts or move reviewer choices. Avoid durable links based solely on mutable array positions.

Compare clinical and form diagnosis candidates side by side, including source, translation, chosen ICD-10 code and reason. Retain the current production choice during evaluation. Surface disagreements for review without changing the current diagnosis priority, eligibility, STP or IAS submission.

### Required acceptance example

Use synthetic documents in both flows. The first note recommends returning in seven days.

| Evidence | Date | Amount (MMK) | Expected association |
|---|---|---:|---|
| Initial note and consultation receipt | 2026-12-01 | 30,000 | Visit 1 |
| Pharmacy receipt | 2026-12-01 | 20,000 | Visit 1 |
| Second note documenting a completed visit and consultation receipt | 2026-12-08 | 20,000 | Visit 2 |
| Pharmacy receipt | 2026-12-08 | 15,000 | Visit 2 |

Expect two documented visits, four distinct vouchers and **85,000 MMK in submitted amounts**. This makes no determination of payable amount. Repeat with the follow-up as the claim form visit date. Preserve the primary-record selection and both sets of evidence.

| Variation | Expected result |
|---|---|
| Remove the second note, retain the planned return and consultation receipt | No automatic consultation clearance based on the planned date alone |
| Duplicate one scan in an email reply or API upload | Still count the physical voucher once |
| Give both consultations the same amount | Retain both distinct dated purchases |
| Second note has low confidence or falls outside the existing 30-day rule | Preserve the existing date-check safeguards |
| Invoice shows service and later print dates | Associate by supported service date |
| Doctor orders a test with no confirmed diagnosis | Preserve the order and uncertainty, never promote it to a confirmed condition |
| Correct a date manually and reprocess | Respect the correction and reassess dependent links and follow-up evidence |

## Phase 4 — Verify and report

From `src/ulink-api/`, start with the relevant suites and add regression tests for both jobs. Run the complete suite before handoff.

```bash
npm test -- --runTestsByPath tests/multiVisitDate.test.js tests/labFollowUpDate.test.js tests/followUpDateNote.test.js tests/documentDates.test.js tests/documentList.test.js
npm test -- --runTestsByPath tests/burmeseOcr.test.js tests/medicalTranslation.test.js tests/noteDiagnosisTerm.test.js tests/claimRecognitionMedicalRecordRescue.test.js tests/claimRecognitionDedupe.test.js
npm test -- --runTestsByPath tests/llmTokenBudget.test.js tests/claimRecognitionTooLong.test.js tests/apiClaimRecognition.test.js tests/apiClaimPreparation.test.js
npm test
```

Compare the candidate against the same held-out baseline using the [scorecard](03_OCR_Implementation_Plan.md). Report counts by source for exact dates, correct visit links, note coverage, reviewer-checked translation and diagnosis, confident errors, changed amounts, latency and review workload. Mocked tests verify logic. Actual readability requires image-based evaluation.

**Decisions for the owner before activation**

- Confirm which visits may share a claim, what evidence establishes a follow-up consultation and how IAS incur dates must be mapped.
- Confirm when an explicit clinical diagnosis may take precedence over a form diagnosis and how conflicts affect review or STP.
- Agree on acceptable accuracy, review workload and runtime, plus where new clinical evidence may be stored and displayed.

Until those decisions are made, keep proposed decisions in offline comparisons. Retain the baseline path for rollback. Never send emails, create or revise IAS claims, upload to the console or delete data without the owner's go-ahead. Do not commit or include secrets or patient details in fixtures, documentation or logs.

For implemented behavior changes, update the [owner's tracker](../../demo/API%20DAY1/PREV_FEEDBACK/20260917_enhancement_status.md) with a dated row and follow the pipeline checklist for affected docs, console verification and deployment steps. Finish with changed files, test results, measured differences, remaining risks, rollback steps and a suggested one-line commit message.
