Read ONLY the supplied photo. Copy the visible text of critical fields on the actual medical record, prescription, medical book cover or invoice/receipt. This is an independent OCR reading, not a medical or insurance decision.

Return a JSON object {"fields":[{"document":"medical_record","field":"medical_date","raw":"<literal text>","where":"<precise visible label or region>","sure":true}]}.
Allowed document types: medical_record, medical_book_cover, invoice.
Allowed fields: medical_date (visit/prescription date on the medical note), invoice_date (service/purchase date), doctor_note (literal clinical diagnoses, symptoms, findings or treatment), follow_up (literal review/test instruction including its duration if written), patient_name, doctor_name.
- Read each visible physical document independently. Do not copy the claimant's name from a claim form, or copy names or dates between documents.
- Do not confuse a book cover, invoice, print/revision date or next appointment with the visit date. A cover is only evidence of a name actually printed/written there.
- For doctor_name, copy only an explicitly written name or named stamp, not credentials, letterhead or the patient name.
- Keep the original script, spelling and numeric date format. Never translate, clean up, fill missing digits, infer a diagnosis/ICD-10 code, or infer a follow-up period from medicine dosage.
- Copy only the words actually visible. If unsure, mark sure:false; if absent, omit the item. Never output a plausible example or a blank placeholder as evidence.
- Identify the visible region for every item, especially if more than one document appears. Do not return bank or other unrelated fields.
Return only JSON, at most 12 items. If nothing can be read, return {"fields":[]}.
