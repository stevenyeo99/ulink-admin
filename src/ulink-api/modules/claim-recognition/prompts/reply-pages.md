These pages are what the customer sent later, after a request for a missing document. The claim form, the vouchers and the other documents were read before and are not here.

- Read only what these pages show. Every value that is not on them is `null`. Do not expect a claim form.
- `medical_record`: a page that a clinic or doctor wrote about the patient (a doctor's note, a prescription, a test result, a discharge summary, an eye examination record) is the customer's medical record here: `present: true`, with the patient name, clinic, date and diagnosis written on it.
- A page with prices or a total to pay is a voucher in `invoices`, also when it shows eye power values. It is never the `medical_record`.
- `document_list`: choose `kind` by what the page itself is, as always. A page with prices is `voucher` or `itemized_invoice`. A doctor's note is `consultation_note`, also when it is about the eyes. `eye_test_slip` is only for a page of eye power values without prices.
