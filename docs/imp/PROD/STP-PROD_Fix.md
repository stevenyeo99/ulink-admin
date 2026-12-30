STP Assesment TO-DO
Meeting Note STP 2026-12-07

1. Add Amount, Visit check (member balance when 0) =
2. Vision claim, Routine Eye check & Spectacle (1 visit per year) =
5. Multiple Benefit Type in one case number = 
6. existing pre-condition check (for individual policy holder type, VD to provide) = PENDING
8. Fraud Case Training (with using sample, VD to provide) = PENDING
10. Assesment Error (feedback from excel)


Meeting Note STP 2026-12-11
2. check more on myanmar language OCR

6. policy contract document to be check & apply into AI knowledge RAG
7. user selected the plan, benefit (but still stucl on the same pipeline entry)


Meeting Note STP 2026-12-18
1. Policy Contract 6.21 (vitamin & supplementA) & 6.35 (Psychologic, mental
4. Infinite loop


---------------------------------------------------------------------------------------------------------------


STP Assesment DONE

Meeting Note STP 2026-12-07
3. Add the original value OCR after revise the value = DONE
4. Suspense code for non STP = DONE (NC claims status)
   ULINK = All non-stp claim will be always suspense until JD3 review & Approve on IAS.
7. IAS Reject Revision (API Issue) = DONE by IAS Claim API Fix Prod (PROD UPDATED)
9.  Token issue (when the Input too large for machine LLM) = DONE by LM Config (PROD UPDATED)
11. Honorific Myanmar user name (list to be apply) = DONE
- Male: Ko / U  
- Female: Ma / Daw
Ko / Ma — commonly used for a polite, friendly tone.  
U / Daw — more formal and respectful.
12. Barcode, Sub Barcode not attach during claim revision = DONE (checked is included the sup barcode)

Meeting Note STP 2026-12-11
1. never select thailand zone plan (benefit plan) = DONE
4. check claimant name & DOB for case dependent (usuall ayas api is parent) = DONE
2. take a look on treatment date free style extract (as long date written & print on medical form)
	- multiple treatment date as candidate (if ayas form & voucher got match, could be the actual medical date) = DONE
3. incur date claim checking (show duplicate claim numbers on the detail checklist) = DONE

Meeting Note STP 2026-12-18
2. balance not enough, give a suggestion to reject. = DONE
3. bank account number just pick the number = DONE