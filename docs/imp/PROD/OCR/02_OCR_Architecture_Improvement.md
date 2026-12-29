# 2. OCR architecture improvement

**Proposal · 2026-12-29** | [Current architecture](01_Current_Architecture.md) | [Phased implementation plan](03_OCR_Implementation_Plan.md)

**Keep the shared reader and let it revisit the original image when a critical field is missing, doubtful or inconsistent.** Start with handwritten medical records and dense invoices. Preserve the existing case statuses, source-specific routing, reviewer corrections and downstream claim checks.

This extends the [hybrid OCR proposal for handwritten dates](../Hybrid_OCR_Architecture.md). The design below is unimplemented. Its accuracy, latency and resource costs need measurement.

## Proposed reading flow

```mermaid
flowchart TD
    I[Email or API page with source ID] --> P[Preserve original and prepare working image]
    P --> T[Read page and identify document regions]
    T --> L{Complete response?}
    L -->|No| R[Bounded retry with more space or overlapping regions]
    R --> Q{Complete after retry?}
    Q -->|No| H[Source-specific manual reading]
    Q -->|Yes| D{Content of each region}
    L -->|Yes| D
    D -->|Claim form or other| G[Existing general reading]
    D -->|Medical| M[Read clinical text and raw dates]
    D -->|Voucher| V[Preserve line items and totals]
    G --> E[Consolidate evidence for the claim]
    M --> E
    V --> E
    E --> C{Critical field uncertain or inconsistent?}
    C -->|Yes| B[Re-read relevant pixels once and compare]
    B --> U{Resolved by source evidence?}
    U -->|No| H
    U -->|Yes| S[Validate existing route schema and business rules]
    C -->|No| S
```

The diagram describes reading and evidence handling. Email still makes its route decision from inbound context and completed primary transcripts before claim extraction. API still uses the fixed AYAS member claim route. Each job owns its own status and side effects.

## 1. Protect the first reading

- Detect a vision response ending with `finish_reason=length` even when text is nonempty. Retry with a bounded larger output allowance or split the page into overlapping regions. Never accept a partial transcript as complete. Keep technical failures retryable.
- Preserve the source document ID, page number and region for each reading. Use the barcode when available. Filenames alone can repeat across submissions. Associate extra readings with the same physical document to avoid double counting.
- Keep the original image unchanged. Correct orientation, crop margins, deskew or enhance contrast on a working copy when the image warrants it. Compare against the original so faint handwriting, decimal marks and stamps survive.
- For a digital PDF, evaluate selectable text when it matches the visible page. Retain visual inspection of handwritten additions and stamps. For scans, use the highest useful source resolution for difficult regions. The repository records delays at 200 DPI, so benchmark selective rendering before changing the global setting.
- Check that Poppler, Tesseract and the English and Burmese language data work in the deployed runtime. Measure missed Burmese pages, including those with no Burmese characters in the initial transcript.

## 2. Choose the reading by content

Use the initial reading to identify likely document types and regions. A single page may contain a form, an embedded medical note and two receipts. Preserve each region's association with the original page. If classification is uncertain, retain the general transcript and flag the uncertainty. Never discard a page on the strength of classification alone.

| Content | Preserve on the first pass | When to revisit the image |
|---|---|---|
| Standard claim form | Printed labels, entered values and checkbox states | Missing or conflicting claim fields |
| Medical note or prescription | Raw clinical wording, patient, provider, doctor and date candidates | Unclear handwriting, missing visit date, uncertain record presence or contradiction with the page inventory |
| Invoice or receipt | Provider, receipt number, service date, rows, totals, stamp and signature | Missing total, doubtful digits, arithmetic conflict or multiple receipts |
| Other or mixed content | General transcript and page evidence | Unassigned text or uncertain document boundaries affecting a decision |

Use the existing local vision infrastructure first. Test an additional layout engine such as PaddleOCR only if row grouping or text location remains a measured problem. Evaluate any external service separately for claim data privacy, authorization and operating cost.

## 3. Medical records and handwritten dates

A standalone prescription must be eligible for visual reassessment even without a “Medical Records” heading. Let the medical reader inspect the source image alongside the transcript. Include the surrounding label, header or signature in a crop so the model can tell which field the handwriting belongs to.

1. Collect visible date candidates from the header, margins, clinical notes and signature area. Preserve the exact text, uncertain characters, location and likely role of each date.
2. Distinguish visit, prescription, follow-up and print dates. Normalize only when the interpretation is supported by the source and date rules.
3. Read the patient's name, clinic, doctor and clinical text independently from the claim form. Preserve the original wording for diagnosis or treatment. Never infer missing handwriting from a plausible diagnosis.
4. If a critical field remains ambiguous, reread the relevant region once. Keep competing readings and their reasons if they disagree. Use the claim form and voucher for consistency checks without copying their values into the medical record.

For example, a doctor's margin note reading `12.8.2?` and a claim form dated 12 August 2026 provide two distinct pieces of evidence. The form date alone cannot establish the missing year digit. If the crop remains unclear, preserve the raw value and ask for review.

## 4. Invoices and financial checks

Keep one record per physical voucher, including separate refunds. Preserve rows as intermediate evidence before mapping to the existing voucher fields. Keep a blank amount distinct from zero. An invoice may carry a gross total, amount paid, balance and net total on the same page.

**Illustrative pharmacy and consultation receipt**

| Description | Quantity | Unit price (MMK) | Discount (MMK) | Printed net (MMK) |
|---|---:|---:|---:|---:|
| Consultation | 1 | 20,000 | 0 | 20,000 |
| Medicine A | 2 | 5,000 | 0 | 10,000 |
| Medicine B | 1 | 3,000 | 500 | 2,500 |
| **Total** | | | | **32,500** |

The application can sum the three printed net amounts to 32,500 MMK. Compare that sum with the printed voucher total. Account for document-level tax, discounts and refunds exactly once. If a row is unreadable or the accounting basis is unclear, report an incomplete reconciliation. Avoid treating the remaining rows as the complete invoice.

If the model reads 37,500 MMK as the total, revisit the printed total and doubtful rows. Keep the discrepancy visible if it persists. Preserve reviewer-corrected amounts. Retain item descriptions and their own amounts for vitamin or supplement review.

For duplicates, compare the receipt number, provider, service date and source evidence when available. Two same-day pharmacy receipts for 15,000 MMK with different receipt numbers should remain separate. Repeated scans of one voucher should contribute only once. Flag ambiguous pairs for review before changing the payable amount.

## 5. Evidence and operational boundaries

- Keep the current claim output contract during evaluation. Record proposed row and region evidence separately in the evaluation results. Decide what must persist before changing the route schema, database or console.
- Preserve each critical field's raw reading, normalized value if supported, source, confidence, reason and alternatives. Retain the distinction between absent, submitted but unreadable, and retrieval failed.
- Limit extra vision calls to difficult pages. Record retries, completion reasons, latency and review outcomes without adding raw medical or bank details to operational logs.
- Keep unresolved critical conflicts available to the existing source-specific review workflow. Do not let a second reading silently override a reviewer or trigger a customer request for a document already supplied.
- Keep the current member checks, document checklist and STP rules in place. Validate changes against the [phased plan](03_OCR_Implementation_Plan.md) before using new readings for decisions.
