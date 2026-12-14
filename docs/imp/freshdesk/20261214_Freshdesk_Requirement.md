FreshDesk
---------

Call on 07 Dec 2026 (Steven and VD)

1. Detect Approve from IAS and update status custom (Pay, Payable Amt)
2. Detect Rejection (Pay)
3. Pending Futher document for user to confirm to sent based on draft. (Email & API)
4. Notes instead of internal email (fresh desk), API (internal email, but the futher document is required create as a note on new ticket)

------------------------------------

Call on 11 Dec 2026 (Steven and VD)

Email submission integrate with STP
1) Claim intimated with sender email to Ulink's handling AYAS email address - ayahealthinfo@ayasompo.com

2) Subject should have the same format. for example

AYA SOMPO - Reimbursement Claim Submission [DANISH REFUGEE COUNCIL] [AYA/YGN/AYH/26000002] [Thandar Oo] CRM:0001182
3) Automation done by FD to put under GROUP - AYA SOMPO (based on receiving email address)

4) User to complete the following FD custom field
Type - Claim Submission
Company Name (Individual policy - put as AYAS, Group Policy follow company name)
Status- change according to the claim status
Policy Holder Name (Individual policy - put as the policy holder name, Group Policy follow company name)
Policy Number - Refer claim submission details
Claim Number - when claim created in iAS and return from there
AYASOMPO Case Number - Refer claim submission details
AYASOMPO Claim Number - Refer claim submission details
Claimant Name - Refer claim submission details
No of Document - total pages of all of the document
Claim Submitted Date (format 21 Nov, 2026 - DD MMM, YYYY)
Complete Claim Date - Refer to the date claimant provide complete document
Claims Uploaded Date - (format 21 Nov, 2026 - DD MMM, YYYY) - can be date AI upload to console
Claim Amount - Refer claim submission details
Approved Claim Amount - return from iAS
Case Uploaded By - STPAI (VD will create)
Case Done By - STPAI (VD will create)
Case Approved By - STPAI (VD will create)
Dental or Vision - Dental Claim, Vision Claim or None
Name of the Bank - Refer claim submission details
Name of Bank account holder - Refer claim submission details
Bank Account Number - Refer claim submission details

5) FD Status
Open - when the claim is newly submitted from AYAS, or when someone replied to ULINK
JD1 Pending Doc - when Ulink ask for further requirement, after send the email, user to change to JD1 Pending Doc
JD2 Voided - when there's issue for member verification stage. For example member not found in iAS
JD2 Pending Approval - when the claim is ready for JD3 approval
JD3 Approved - when the claim is approved with CSR