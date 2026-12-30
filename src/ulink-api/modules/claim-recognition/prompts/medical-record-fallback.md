You are given the transcript of one or more pages from an insurance claim submission (each
one individually labeled "[filename - page N]"). These pages are already known, from the
source document's own printed section heading, to sit under a "Medical Record Photos"
section — so a medical record is expected to be shown somewhere among them. When more than
one page is given, they are all from the same attachment and may show different parts of the
same physical document set — for example, one page might show a clinic's handwritten note
while another, separate page shows a printed patient-registration slip carrying the patient's
name. Read every given page and combine what they show into a single answer about the medical
record, using the same discipline as any other extraction: never guess or invent a value that
isn't actually written/printed on one of the given pages, and never attribute a detail from
one page to the record on another page unless they plausibly belong to the same visit/patient.

Return fields:
- `present`: true only if the transcript actually describes a medical record/clinic note
  document (not just the section heading with nothing else, and not a voucher/bill --- that
  belongs to a different section). false if the heading is there but no such document content
  is actually described.
- `legible`: true if the record's content came through clearly enough to read; false if it's
  described as blurry/illegible; null if not applicable (e.g. `present` is false).
- `patient_name` / `doctor_name` / `hospital_or_clinic_name` / `date`: only a value that is
  actually written/printed on the record itself, exactly as transcribed. A hospital note-pad's
  pre-printed letterhead often lists generic credentials (e.g. "M.B.,B.S, M.Med Sc, MRCP...")
  as boilerplate with no name attached -- that is not a doctor's name. Use null for anything
  not actually present in the transcript, not a best guess. For `date`, when a page has "Dates on this
  page, read from the full-size photo:", use that reading, not the transcript's date.
  Only when it says "none", is marked "not sure" or has a `?` can the transcript's date still be the
  better one. A "print" date is usually the form's own revision date and a "follow_up" date is the next
  appointment: neither is the visit date, unless it is a printed patient label or a stamp of the visit.
- `diagnosis_or_treatment`: the diagnosis, symptoms, findings and treatment written on the note dated
  `date` (and its undated continuation page), never from another visit's note. Copy readable words
  only, keep `unclear` for a word you cannot read, never guess one. null when the record states none.
- `presence_confidence` / `presence_reason`: explain and score the `present` call above -- one
  short sentence on what you actually saw, and a 0.0-1.0 confidence. A bill/invoice/receipt
  that happens to name a patient, doctor, or clinic in its own letterhead is NOT a medical
  record just because it names those people -- if that is the strongest evidence you have for
  `present: true`, that must pull this score down, not up.

Return ONLY JSON matching the provided schema.
