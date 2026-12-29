# Hybrid OCR Architecture for Medical Claims

## Objective

Improve handwritten date extraction from claim forms, medical records and invoices using local vision LLMs (LM Studio), while retaining the existing OCR pipeline.

## Proposed Workflow

``` mermaid
flowchart TD
 A[PDF] --> B[Preprocess and deduplicate]
 B --> C[Classify document]
 C --> D[Claim form: native text or OCR]
 C --> E[Medical record: vision OCR]
 C --> F[Invoice: native text or vision OCR]
 D --> G[Document-specific JSON extraction]
 E --> G
 F --> G
 G --> H{Missing or uncertain field?}
 H -->|Yes| I[Targeted vision re-extraction]
 H -->|No| J[Cross-document validation]
 I --> J
 J --> K{Unresolved conflict?}
 K -->|Yes| L[Human review]
 K -->|No| M[Validated JSON]
```

## Key Implementation Steps

1.  **Preprocessing:** Extract native PDF text where available. For scans, extract original images, correct orientation, crop borders, deskew and enhance contrast. Preserve originals and detect duplicate pages.
2.  **Classification:** Identify claim forms, medical records and invoices by actual content, not attachment labels.
3.  **Extraction:** Use document-specific prompts and JSON schemas. For handwritten medical records, provide the original image alongside raw OCR text to the extraction model.
4.  **Targeted retry:** For missing or suspicious dates, locate candidate regions, crop and reread them. Use overlapping image tiles when localization fails.
5.  **Normalization:** Preserve raw dates, parse valid formats using deterministic code, and retain ambiguous interpretations.
6.  **Validation:** Compare visit dates, invoice dates, patient identity and amounts across documents. Never silently replace a medical date with a claim or invoice date. Route unresolved fields to human review.

## Dedicated Medical Date Prompt

``` text
Inspect the document image for all printed and handwritten dates,
including unlabeled dates in margins, headers and near signatures.
Preserve the exact visible characters. Use ? for unreadable digits.
Return each candidate's raw value, location, possible date type,
readability and alternative readings. Do not guess or normalize.
Return an empty candidate array if no date is visible.
```

## Example Date Evidence (Illustrative)

``` json
{
  "page_number": 5,
  "raw_value": "12.8.26",
  "normalized_value": "2026-08-12",
  "possible_date_type": "visit_date",
  "status": "requires_verification",
  "cross_document_support": true
}
```

## Suggested Technology

-   Node.js + LM Studio: orchestration and local vision inference.
-   PyMuPDF / PDF.js: PDF text and image extraction.
-   OpenCV / Sharp: preprocessing and cropping.
-   ImageHash: duplicate detection.
-   PostgreSQL: extracted values, evidence and review history.

## Implementation Priority

1.  Orientation correction and image preprocessing.
2.  Image + OCR text extraction for medical records.
3.  Targeted date retry and cross-document validation.
4.  Benchmark against the existing text-only pipeline using 50--100 manually verified records. Track exact date accuracy, missing dates, incorrect dates, latency and review rate.

**Note:** This is a proposed architecture, not a benchmarked implementation. RAG and fine-tuning are optional later improvements.
