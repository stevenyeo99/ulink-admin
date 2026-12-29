# 3. Phased OCR implementation plan

**Proposed work · 2026-12-29** | [Current architecture](01_Current_Architecture.md) | [Improvement proposal](02_OCR_Architecture_Improvement.md)

**Scope for Claude Code — OCR capability only.** Improve the evidence that Email and API cases supply to the existing claims pipeline. Use the [implementation guide](04_Claude_Code_Implementation_Guide.md) for source files, test commands and examples. This plan defines the scope where earlier proposals or the guide discuss broader changes. No implementation or deployment is included in this document.

## Compatibility requirements

- Keep both jobs, route selection, status transitions, retry rules, review thresholds and customer communications unchanged. Preserve the separation of Email and API cases.
- Keep existing output keys, types, null handling, page labels and reviewer corrections compatible. Keep supplementary evidence separate during evaluation. Do not require a new route schema, persisted fields or changes to consumers.
- Leave member verification, voucher deduplication, document checks, follow-up eligibility, translation usage, ICD-10 and benefit selection priorities, STP, IAS payload mapping and submission behavior unchanged.
- Record proposed business changes separately for owner approval. Questions about settling two visits under one claim, changing IAS incur dates or prioritizing a doctor's diagnosis do not block OCR evaluation.

**Two checks protect existing behavior.** With identical extracted inputs and fixed downstream responses, the same rules must produce the same decisions. With improved readings, a decision may legitimately differ. Trace each difference to reviewer-confirmed source evidence before activation.

| Phase | Deliverable | Decision before proceeding |
|---|---|---|
| 0 | Baseline for both sources | Where does the first error occur? |
| 1 | Reusable page reading and evidence | Do valid readings survive supplementary failures? |
| 2 | Clinical text, translation and dates | Does each field improve on held-out documents? |
| 3 | Multiple visits and voucher associations | Can each match be traced to its source? |
| 4 | Shadow comparison and reversible rollout | Are differences explained and costs acceptable? |

## Phase 0 — Establish the baseline

1. Verify Poppler, Tesseract, `eng` and `mya` with actual sample pages in each target runtime. The local review saw `spawn tesseract ENOENT`. Record installed versions, model, context, page limit, DPI and prompts alongside results.
2. Start with 20–30 reported problem cases if available and known-good controls. Use authorized, de-identified examples with reviewer-confirmed expected values. Include both Email and API cases, original submissions and later additions. Keep multiple scans of one claim together when separating development and held-out evaluation sets.
3. Compare the original image, transcript, extracted fields and final checklist outcome. Label the first failure as source quality, transcription, extraction, translation, visit association, duplicate handling or downstream interpretation.
4. Run offline without sending emails, calling IAS create or revise, uploading documents or modifying live case outcomes. Keep claim images and personal data out of the repository.

### Suggested starting sample

| Primary group | Documents |
|---|---:|
| Standard claim forms | 15 |
| Printed medical records | 15 |
| Handwritten medical records | 20 |
| Burmese medical records | 15 |
| Simple invoices | 15 |
| Dense itemized invoices | 20 |
| Handwritten vouchers | 15 |
| Poor-quality photographs | 15 |
| Multiple receipts on one page | 10 |
| **Total** | **140** |

Assign each example one primary group and add secondary tags for language, handwriting, rotation, blur and source. Include a dedicated handwritten-date subset in line with the [earlier proposal](../Hybrid_OCR_Architecture.md). The sample is a starting point, not a production accuracy guarantee.

**Exit criteria** — Reviewers agree on expected results, including genuinely unreadable fields. Record baseline counts and agree on acceptable processing time, review workload and error limits before evaluating changes.

## Phase 1 — Strengthen the shared page reader

Work in [shared recognition](../../../../src/ulink-api/modules/claim-recognition/service.js) and the [LLM client](../../../../src/ulink-api/modules/claim-recognition/llmClient.js). Verify the [API caller](../../../../src/ulink-api/modules/api-claim-recognition/service.js) and Email path separately.

1. Preserve the original image. Reuse [page preparation](../../../../src/ulink-api/modules/claim-recognition/rasterize.js) for selective crops, rotation or contrast adjustment. Access pixels before temporary cleanup or render the selected page again from storage.
2. Use the same bounded visual rereading logic for uncertain dates and clinical text. Keep field-specific prompts separate. Skip extra calls for clear fields. A failed supplementary call must preserve the valid primary reading, its evidence and any human correction.
3. Recognize a nonempty response cut short by the page token limit. Test bounded recovery on a dense invoice with its total on the last line. Mark an unresolved candidate incomplete in evaluation and block its promotion. If handling it in production requires a new transition or retry policy, document that separately.
4. Reuse existing field evidence where possible. Track the source document ID, page, region when relevant, raw and normalized values, confidence, reason and reading method in the comparison. Distinguish unreadable, missing and unavailable evidence. Keep original Myanmar text separate from English translation.

**Exit criteria** — Both jobs pass normal, empty, truncated, timeout and optional-failure fixtures. Disabling the enhancement restores baseline outputs without extra calls. A second reading of the same page never creates a second voucher.

## Phase 2 — Improve four field-reading capabilities

Use the [recognition prompts](../../../../src/ulink-api/modules/claim-recognition/prompts) and [medical fallback](../../../../src/ulink-api/modules/claim-recognition/service.js#L604) as starting points. Compare the first reading with original pixels where needed. Include standalone notes without standard headings.

| Capability | What to demonstrate | Compatibility check |
|---|---|---|
| Myanmar to English | Compare source transcription and translation separately for typed, handwritten and mixed-language text. Preserve negation and uncertain words. Test a missed Myanmar script detection. | Keep the existing uses of translated text and the original wording sent to IAS. |
| Medical and invoice dates | Capture raw candidates, including Myanmar digits, and distinguish visit, planned return, service, payment and print dates. Normalize only supported interpretations. | Never fill an unreadable medical date from the claim form or voucher. Keep date checks unchanged. |
| Doctor's notes | Capture readable notes for each documented consultation, including cases with no lab voucher. | Keep general notes separate from `medical_record.doctor_note`. Its presence can signal that the existing lab follow-up assessment ran. |
| Written diagnosis | Distinguish an explicit diagnosis from symptoms, orders and treatment. Preserve uncertainty and clinical wording. | Do not infer a diagnosis from medication or change which source drives ICD-10 selection. |

**Exit criteria** — Report each capability separately for both sources. Review confident errors, omitted notes and any changed meaning with a qualified reviewer. Keep a capability disabled if it misses the agreed accuracy or safety targets.

## Phase 3 — Recognize multiple treatment dates and visits

Associate evidence for each documented encounter in the evaluation output. Preserve the primary `medical_record`, `document_list` and individual `invoices.items[]` dates. Use patient, provider, service date and clinical context to explain a link. Leave ambiguous links unresolved. A planned return alone does not establish a completed consultation.

The [existing multi-visit tests](../../../../src/ulink-api/tests/multiVisitDate.test.js) already cover matching a voucher to another trusted doctor's page within 30 days of the primary record. Preserve that rule and the separate [lab follow-up checks](../../../../src/ulink-api/modules/document-checking/labFollowUp.js). A proposed visit association cannot independently clear a mismatch or authorize reimbursement.

Run the [two-visit example](04_Claude_Code_Implementation_Guide.md#required-acceptance-example) through both sources. Expect two documented visits, four vouchers and 85,000 MMK submitted. Repeat with the second note missing, equal consultation prices, duplicate scans, different page order and a corrected date. Verify that each physical voucher contributes once and reviewer choices stay attached to the right voucher.

**Exit criteria** — Measure correct, missed and incorrect associations separately. Explain each proposed match by source page. Record any existing deduplication or eligibility defect separately without changing those rules.

## Phase 4 — Validate and roll out

1. Run both readers on the same held-out cases in shadow mode. Only the baseline may supply live decisions. Keep candidate output out of case updates, emails, uploads and IAS calls. Compare source-specific outcomes, including Email acknowledgment eligibility, API suspense, document requests and STP eligibility.
2. Review newly confident errors, missed documents, changed financial decisions and slow cases. Repeat the focused tests for token budgets, API recognition, medical rescue, deduplication, sideways reading and Burmese OCR. Verify real OCR binaries separately from mocked tests.
3. Pilot only approved OCR capabilities in a controlled environment. Keep enhancements off by default and independently reversible. Test disabling them without reprocessing live cases. Keep the previous prompts, configuration and compatible code available for rollback. Check processing time and queue growth before widening the rollout.
4. Pause expansion for unexplained financial differences, incorrect patient matches, silent truncation or performance outside agreed limits. Restore the previous reader and identify affected cases for review. Avoid automatically resending emails or repeating IAS operations.
5. Record actual behaviour changes in the [owner's tracker](../../demo/API%20DAY1/PREV_FEEDBACK/20260917_enhancement_status.md) when implemented. Follow the repository pipeline change checklist for job, status, email or setting changes.

### Scorecard for every phase

Report raw counts and denominators by source and document group. Keep missing values separate from wrong values. Use the same held-out cases and confidence definition for both readers.

| Measure | Calculation |
|---|---|
| Critical field accuracy | Correct values divided by reviewer-readable fields, separately for dates, names, diagnoses and amounts |
| Clinical notes and translation | Readable notes captured per documented visit, source transcription errors and translation errors counted separately |
| Visit associations | Correct, missed and incorrect voucher links against reviewer-confirmed visits |
| False missing documents | Present documents reported missing divided by confirmed present documents |
| Incorrect confident readings | Wrong high-confidence values divided by all high-confidence values |
| Voucher count accuracy | Cases with the correct number of physical vouchers divided by cases containing vouchers |
| Financial accuracy | Exact MMK matches for voucher totals and supplement amounts, reported separately |
| Review workload | Cases requiring manual review divided by cases processed |
| Runtime | Median and 95th percentile seconds per page and per case, extra calls, retry counts, tokens per case and GPU utilization where available |

## Future fields and capacity

Reuse page preparation, targeted rereading, evidence, translation and value validation when a new field is requested. For example, a DOB reader can reuse date parsing while keeping its own source labels. An NRC or bank account reader can reuse digit crops while retaining its own validation and privacy requirements. Add a field-specific example, regression fixtures and shadow comparison before enabling each addition.

Defer structured invoice rows, financial reconciliation, additional languages, new OCR engines and caching until measured needs justify separate work. Use latency, token cost, retry rates and GPU utilization to decide when to optimize. Keep one shared reader and avoid a separate pipeline per field.
