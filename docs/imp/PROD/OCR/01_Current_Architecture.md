# 1. Current OCR architecture

**Code review · 2026-12-29** | [Improvement proposal](02_OCR_Architecture_Improvement.md) | [Phased implementation plan](03_OCR_Implementation_Plan.md)

Email and API cases share one page reader and field extractor. Their jobs gather different documents, decide the claim route differently and save separate outcomes. **The main loss of information can happen when the vision model converts a page into plain text.** Later extraction and medical reassessment generally cannot recover handwriting or table relationships omitted from that text.

This review describes the repository implementation. Recognition accuracy and the frequency of the risks below have yet to be measured on real claims.

## From submission to recognition

```mermaid
flowchart TD
    E[Email attachments and approved linked files] --> P[Prepare page images]
    A[API console submissions, uploads and replies] --> P
    P --> V[Transcribe each page with the vision model]
    P --> O[Check orientation in parallel]
    O --> X[Optional upright reading]
    V --> B[Optional typed Burmese OCR]
    V --> D{Case source}
    D -->|Email| R[Decide route using transcripts and inbound email]
    R -->|No match| N[NOT_RECOGNIZED]
    R -->|Matched| F[Extract fields from combined text]
    D -->|API fixed route| F
    X --> F
    B --> F
    F --> S[Validate schema and normalize values]
    S --> M[Conditional medical and follow-up checks]
    M --> T[Save source-specific outcome]
    T -->|Recognized| C[Member verification then document checking]
```

The [pipeline](../../../../src/ulink-api/modules/pipeline/service.js) runs jobs in order. Each job selects eligible cases by status. A recognized case is ready for member verification. Document completeness and STP eligibility are decided later in the [claim flow](../../CLAIM_FLOW_END_TO_END.md).

| Behaviour | [Email recognition](../../../../src/ulink-api/modules/claim-recognition/service.js#L824) | [API recognition](../../../../src/ulink-api/modules/api-claim-recognition/service.js) |
|---|---|---|
| Entry | `READY_FOR_DOCUMENT_READING` | `API_MATERIALS_DOWNLOADED`, `API_REPLY_RECEIVED`, `API_UPLOAD_RECEIVED` |
| Documents | Inbound attachments across threads, including files retrieved from body links during intake | Downloaded console documents, all case-page uploads and reply attachments from all rounds |
| Links inside PDFs | Fetch approved hosts and reuse stored linked files. A failed retrieval is recorded as submitted with unknown content | No equivalent link traversal in this job |
| Route | Inbound subject, body and primary transcripts. Outbound team messages are excluded | Always `ayas_member_claim`. Missing or disabled route raises an error |
| Success | `RECOGNIZED`, save case fields and queue a one-time acknowledgment | `API_RECOGNIZED`, save fields, page count and primary transcripts in the API step output. No acknowledgment |
| Review | `MANUAL_REVIEW` | `API_MANUAL_REVIEW` |
| No matching route | `NOT_RECOGNIZED`, skip extraction and queue the unrecognized-submission email | No route classification |

Both jobs reread the gathered documents on resubmission. Email skips a case with no attachments. A matched Email route below the configured threshold still goes through extraction and remains in manual review. **Route confidence measures claim type, not the accuracy of a date or amount.**

## How a page is read

1. [Prepare images](../../../../src/ulink-api/modules/claim-recognition/rasterize.js). Poppler renders PDFs as JPEG pages at quality 80. Direct JPG and PNG attachments keep their original image data. The reader does not extract selectable PDF text for claim fields.
2. [Transcribe](../../../../src/ulink-api/modules/claim-recognition/prompts/transcribe-page.md). The same prompt covers forms, free handwriting, vouchers, letterheads, stamps, signatures and delegation letters. It asks for plain text with labels, `unclear`, doubtful characters marked `[?]` and alternatives where possible.
3. [Check orientation](../../../../src/ulink-api/modules/claim-recognition/sidewaysPage.js) alongside transcription. For a sideways page, Tesseract compares English words after left and right turns. The winner needs at least 10 confident words and three times the other count. The vision model reads that rotation again. Slight tilt and upside-down pages receive no correction.
4. [Read typed Burmese](../../../../src/ulink-api/modules/claim-recognition/burmeseOcr.js) only when the primary transcript contains Burmese. Tesseract uses `mya+eng` and retains Burmese lines with their preceding lines. Supplementary OCR can render up to 3,508 pixels on the long side.
5. Label each reading by file and page. Only the main field extraction receives the supplementary readings. Email routing, transcript-based corrections and medical fallback use the primary text.

[Console download](../../../../src/ulink-api/modules/api-material-download/service.js#L115) normally builds one PDF per barcode and falls back to individual files if merging fails. It embeds images at the recognition DPI. Rendering newly merged images at the same DPI approximately preserves their source dimensions. Raising that setting alone cannot restore detail absent from the photograph. [Case-page uploads](../../../../src/ulink-api/modules/case-upload/upload.js) use a separate PDF merge path.

### Settings to verify in each environment

| Setting | Repository default | Local review snapshot |
|---|---:|---:|
| Cases per job run | 5 | 5 |
| Email route confidence threshold | 0.6 | 0.6 |
| PDF raster DPI | 100 | 100 |
| Maximum output tokens per page | 800 | 800 |
| Model context tokens | 30,976 | 65,536 |
| Extraction output reserve | 6,000 | 16,000 |
| Estimated input budget including prompt and schema | 24,976 | 49,536 |

[Configuration](../../../../src/ulink-api/config/index.js#L40) allows separate vision and assistant models. The local vision model was Qwen3.6-35B-A3B. These values do not establish UAT or production settings. Tesseract was unavailable to the local test process. Both supplementary paths can skip work when dependencies are missing.

## From transcripts to claim fields

[Field extraction](../../../../src/ulink-api/modules/claim-recognition/service.js#L722) combines all page transcripts, extra readings and, when enabled, up to five trusted reviewer notes for the same hospital. The notes describe previous mistakes without carrying prior claim values. The assistant returns JSON using the enabled route schema in `ulink_claim_routes`.

The [extraction prompt](../../../../src/ulink-api/modules/claim-recognition/prompts/extract-fields.md) separates claim form values from supporting documents. It requests claimant, policy, claim, medical, voucher, bank and delegation information, document presence, a page inventory and evidence with confidence, reason and source page. AJV checks the response structure. An invalid optional page inventory can be dropped and out-of-range evidence scores become null. Schema validity alone cannot establish factual accuracy.

### Medical records

The extractor looks for the relevant visit, patient, provider, doctor, date, diagnosis or treatment, presence and legibility. It normalizes claimant DOB and delegation details separately and can recover account numbers from labeled text.

The [medical fallback](../../../../src/ulink-api/modules/claim-recognition/service.js#L604) runs when presence is unconfirmed, the record is illegible, presence confidence is below 0.5 or the presence reason mentions a bill, invoice or receipt. It first requires a transcript heading matching “Medical Record”, “Medical Records” or their photo headings.

- For an illegible record it examines the attachment's transcripts, including linked pages. It accepts an improvement only if the result is present, legible and has a patient name.
- For a missing or doubtful record it examines a linked transcript if found, otherwise the heading page. A doubtful positive can be reversed.
- It preserves the original diagnosis or treatment. It cannot inspect the original pixels. A standalone prescription without the heading can miss this fallback entirely.
- [Doctor follow-up](../../../../src/ulink-api/modules/claim-recognition/doctorFollowUp.js) uses transcripts to investigate certain lab vouchers dated differently from the medical record, including follow-up instructions and consultation fees.

### Invoices and vouchers

Each physical voucher should produce one `invoices.items[]` entry. The prompt requests type, patient, provider, service date, subtotal, legibility, breakdown, stamp or signature evidence, supplements and an AI recount of printed lines. Refunds are separate negative entries. Individual charge rows are not retained as structured data.

[Deduplication](../../../../src/ulink-api/modules/claim-recognition/service.js#L441) merges equal non-null subtotals and voucher types when dates are compatible. Missing dates and dates differing only by year can pass this test. Two genuine same-price purchases may therefore merge. [Document checking](../../../../src/ulink-api/modules/document-checking/checklist.js#L1238) flags a difference of at least one unit between eligible positive subtotals and the AI recount. Both numbers depend on the reading.

## Failure handling and review priorities

| Condition | Current handling | Risk to investigate |
|---|---|---|
| Empty vision response | Up to three attempts, then an error | Repeated failure leaves the case for retry |
| Nonempty page response stopped by token limit | [Page reader](../../../../src/ulink-api/modules/claim-recognition/llmClient.js#L151) accepts the text | Dense invoice can lose its final rows or total silently |
| Main claim text over budget or capped field extraction cut short | Source-specific manual review with `DOCUMENTS_TOO_LONG` | Distinguish this from page truncation |
| Invalid required extraction structure | Source-specific manual review with `SCHEMA_VALIDATION_FAILED` | A valid response may still contain a wrong digit |
| Main model timeout or network error | Job reports failure and leaves status for retry | Reprocessing repeats page work |
| Optional reading fails | Continue with available evidence | Missing OCR dependencies can reduce coverage |
| Missing or illegible supporting document | Later checklist and configured review rules apply | A reading failure can be mistaken for missing evidence |

The [improvement proposal](02_OCR_Architecture_Improvement.md) addresses these risks in the shared reader while keeping Email and API decisions separate.
