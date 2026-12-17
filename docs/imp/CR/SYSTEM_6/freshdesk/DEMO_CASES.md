# Freshdesk demo cases

This file maps each case in the dev database to the Freshdesk test that it shows. Use it to pick a case for a demo. The tickets are on the trial account `ulinkassist.freshdesk.com`. The test numbers point to `FRESHDESK_TEST_PLAN.md`.

Snapshot: dev database `ulink_cases`, 2026-12-17. The status is the case status on that date. A later pipeline run can move a case.

## Email cases

| Ticket | Case | Claimant, policy | Case status | Claim | Test | What it shows |
|---|---|---|---|---|---|---|
| 10 | `c860cafe-25ef-4412-84e0-c63c928a0fd9` | Su Yin Mon, AYA/YGN/AYH/25000660 | DOCUMENTS_REVIEW | | 2 | Missing documents: the request is a private note first, a person releases it as a reply, the ticket goes to JD1-Pending Doc. The member reply sets Open, and a reminder is held for review. |
| 11 | `21adcad0-1d7d-45f0-bfc3-5bedd04dac32` | Yu Wah Khaing, AYA/YGN/AYH/25000570 | CLAIM_APPROVED | 2612150001 | 7 | Non-STP claim that JD3 approved: JD2-Pending Approval, then JD3-Approved, Approved Claim Amount, Case Approved By STPAI. |
| 12 | `6b0cbc7b-2711-4c0d-a130-70581cb12905` | AYA/YGN/AYH/25000660 | READY_FOR_DOCUMENT_READING | | None | Do not use for a demo. The ticket carries a Word file with a `.pdf` name, and each run logs `pdftoppm failed`. |
| 13 | `2918f08e-1af1-431e-8ce6-aa9d6e187a5e` | Hsu Myat Pyae, AYA/YGN/AYH/25000660 | MEMBER_VERIFIED | | 4 | Member check fails (SAME_DATE_CLAIM): ticket at JD2-Voided, the team notice is a private note, the member gets only the acknowledgement. |
| 14 | `b73b2ae5-bdda-4295-b564-5c81ef2eeb54` | Phyo Nyi Nyi Thant, AYA/YGN/AYH/24000223 | CLAIM_CREATED | 2612150002 | 5 (and 3, blocked) | A status that Ops set by hand (Pending) is not overwritten by the pipeline. It is not STP (diagnosis R69). |
| 15 | `ca406add-092b-46c8-97fb-7011469570a4` | Mg Kaung Nyan Lynn, AYA/YGN/AYH/25000570 | CLAIM_CREATED | 2612150003 | 3 (blocked) | Claim created after five document corrections. It is not STP (diagnosis R69), so it does not show the STP flow. |
| 17 | `84f9692a-b338-4746-9565-8b1a185adf91` | Zay Yar Tun, AYA/YGN/AYH/25000660 | DOCUMENTS_REVIEW | | None | Not in a test record. Sample 1 from `docs/imp/demo/20260914/samples/1`, held for document review. |
| 18 | `3d39c70b-7206-438a-bc65-8992178cace6` | Test A, AYA/YGN/AYH/25000570 | EMAIL_RECEIVED | | Agent check | A new ticket with no agent assigned becomes a case. No documents, so it goes no further. |
| 19 | `14c90e48-8a7e-4aca-8955-3a3d4cb20daa` | Test B, AYA/YGN/AYH/25000570 | EMAIL_RECEIVED | | Agent check | Do not use for a demo. The ticket has an agent assigned, so the new code skips it. A scheduled run with the old code took it at 02:30 UTC, after the test. |

## API cases

| Ticket | Case | TPA case | Case status | Claim | Test | What it shows |
|---|---|---|---|---|---|---|
| None | `d47990e0-9433-459a-973b-8d020a81c3e6` | AYA-CL-26043772 | API_CLAIM_REVISED | 2610110032 | 6 (first try) | API claim with complete documents: revised in IAS, no request held, so no Freshdesk ticket. The internal emails went by SMTP. |
| 16 | `146a7b49-a184-4948-9d23-98c8f53b9e37` | AYA-CL-26043392 | API_CLAIM_APPROVED | 2610080016 | 6, 8, 10, 11 | The full API flow on one ticket. A new ticket asks for missing documents, with the draft as a private note. A person releases the reply, and the custom fields fill. The member replies with the file, and the claim is revised (JD2-Pending Approval). JD3 approves it (JD3-Approved, Case Approved By STPAI). |

## Best cases for a demo

- Email flow, missing documents: ticket 10.
- Email flow, claim created and approved: ticket 11.
- Email flow, member check fails: ticket 13.
- API flow from start to end: ticket 16.
- Human-handled ticket is skipped: tickets 18 and 19, after a fresh run with the new code.

No case shows an STP email claim yet (test 3 is blocked). It needs a new sample on policy 25000570 with one clear diagnosis.

## Case details for a replay

Each section gives what you need to send the same claim again. Files are under `STORAGE_ROOT` (`/mnt/c/client/ulink/claims`) on the dev machine. A file marked missing is not on disk.

### Ticket 10, case `c860cafe` (EMAIL)

TPA case number: `AYA-CL-26037381`. Claim: `none`. Test: 2.

Subject: `AYA SOMPO - Reimbursement Claim Submission [ATOM MYANMAR LIMITED] [AYA/YGN/AYH/25000660] [Su Yin Mon] CRM:0001024`

Body:

```
Dear [Ulink Assist Team]

We'd like to inform you that a claim is intimated for
[AYA/YGN/AYH/25000660] with below information.

Claimant Name

Su Yin Mon

Claimant Date of Birth

06/27/1990

Claimant Gender

Claimant NRC no or Passport no

12/La Tha Na ( N ) 021793

Relationship with main policy holder

Claimant Member Reference ID

Phone Number

09791000286

Email Address

Thi.ha@aml.mobi

NRC no or Passport no

184676966

Product Name

AYA Health Insurance (non motor)

Type of Plan

CAFETERIA PLAN

Policy Holder Name

ATOM MYANMAR LIMITED

Policy Number

AYA/YGN/AYH/25000660

Date of Birth (main policy holder)

Gender of the main policy holder

Policy Holder Member Reference ID

C000075782

Inception Date

12/14/2025

Effective date

12/14/2025

Expiry Date

12/14/2026

Termination Date

12/14/2026

Submitted Date

9/7/2026 3:18 PM

Claim No

CL/YGN/AYH/26028744

Case No

AYA-CL-26037381

Claim Benefit Type

Reimbursement

Type of patient

Vaccination

Appointment Date / Visit Date

07/25/2026

Doctor Name

May Thinzar Htoo

Diagnosis

Hepatitis B Second time

Hospital Name

Pun Hlaing

Estimate Amount

59,500

Hospitalization Day

Treatment is Outside

False

Bank Name

CB

Bank Address

Nay Pyi Taw

Bank Account Name

U Thiha

Bank Account No

0068600500013986

AYASOMPO Health Plan

AYA HEALTH CAFETERIA PLAN

Type of Plan

CAFETERIA PLAN

SI Amount

165,000,000
```

Member reply (2026-12-15T13:17 UTC):

```
I will send the medical report tomorrow

On Tue, 15 Dec 2026 at 19:54, ulink-staging <
support@ulinkassist.freshdesk.com> wrote:

> Dear Valued Customer,
>
> Please be informed that in order to process the claim that have submitted,
> the following information needs to be completed:
> 1. No Medical Report(s)
>
> Please re-submit the required document(s) in order to start the claims
> process. Should you have any questions, kindly contact us at
> ayahealthinfo@ayasompo.com or call our hotline during office hours.
>
> Please be note that claim might be rejected in event that they do not meet
> the requirements regardless of requesting for the additional documents.
>
> Please note that if all the necessary documents supporting your claim have
> been satisfactorily submitted, we will notify you of the claim outcomes in
> 2-7 business days for small claims and 7-10 business days for large claims
> on average.
>
> Thank you & Best Regards,
> ULINK AI Bot
> 10:5082281
>
```

Files:

- `Claim-Notification-Non-Motor-Eclaim-09-07-2026-16-36.pdf.pdf`: `/mnt/c/client/ulink/claims/2026/12/15/c860cafe-25ef-4412-84e0-c63c928a0fd9/3cf3e050-1300-4176-8b7a-7e5d39a8d354/0-Claim-Notification-Non-Motor-Eclaim-09-07-2026-16-36.pdf.pdf`
- `E-Claim-Submission-NonMotor-AYAHealth-Eclaim-6a9ed5d2a3812716a3d662b1-09-07-2026-21-49-00.pdf.pdf`: `/mnt/c/client/ulink/claims/2026/12/15/c860cafe-25ef-4412-84e0-c63c928a0fd9/3cf3e050-1300-4176-8b7a-7e5d39a8d354/1-E-Claim-Submission-NonMotor-AYAHealth-Eclaim-6a9ed5d2a3812716a3d662b1-09-07-2026-21-49-00.pdf.pdf`

### Ticket 11, case `21adcad0` (EMAIL)

TPA case number: `AYA-CL-26034880`. Claim: `2612150001`. Test: 7.

Subject: `ULINK // 318352 // AYA SOMPO - Reimbursement Claim Submission [IRRAWADDY GREEN TOWERS LIMITED] [AYA/YGN/AYH/25000570] [Yu Wah Khaing] //`

Body:

```
Dear Team,
We'd like to inform you that a claim is intimated for
[AYA/YGN/AYH/25000570] with below information.
Claimant Name Yu Wah Khaing
Claimant Date of Birth 03/25/1992
Claimant Gender
Claimant NRC no or Passport no 8/MAKANA(N)217826
Relationship with main policy holder
Claimant Member Reference ID
Phone Number 09123456789
Email Address Testing12345.com

NRC no or Passport no 106413401
Product Name AYA Health Insurance (non motor)
Type of Plan CAFETERIA PLAN
Policy Holder Name IRRAWADDY GREEN TOWERS LIMITED
Policy Number AYA/YGN/AYH/25000570
Date of Birth (main policy holder)
Gender of the main policy holder
Policy Holder Member Reference ID C00066052
Inception Date 11/01/2025
Effective date 11/01/2025
Expiry Date 11/01/2026
Termination Date 11/01/2026
Submitted Date 8/25/2026 9:24 AM
Claim No CL/YGN/AYH/26027127
Case No AYA-CL-26034880
Claim Benefit Type Reimbursement
Type of patient Outpatient
Appointment Date / Visit Date 08/22/2026
Doctor Name Dr Su Myat Naing
Diagnosis Air Flow Treatment
Hospital Name DR. TEETH
Estimate Amount 145,000
Hospitalization Day
Treatment is Outside False
Bank Name CB
Bank Address CB
Bank Account Name Daw Yu Wah Khaing
Bank Account No 12345678910
AYASOMPO Health Plan AYA HEALTH CAFETERIA PLAN
Type of Plan CAFETERIA PLAN
SI Amount 55,000,000
```

Files:

- `Claim-Notification-Non-Motor-Eclaim-08-25-2026-09-59.pdf`: `/mnt/c/client/ulink/claims/2026/12/15/21adcad0-1d7d-45f0-bfc3-5bedd04dac32/9ab6e57c-f041-42b0-9eef-c5ef5707bacf/0-Claim-Notification-Non-Motor-Eclaim-08-25-2026-09-59.pdf`
- `E-Claim-Submission-NonMotor-AYAHealth-Eclaim-6a8d5f3a291ef27794d9098b-08-25-2026-15-54-30.pdf`: `/mnt/c/client/ulink/claims/2026/12/15/21adcad0-1d7d-45f0-bfc3-5bedd04dac32/9ab6e57c-f041-42b0-9eef-c5ef5707bacf/1-E-Claim-Submission-NonMotor-AYAHealth-Eclaim-6a8d5f3a291ef27794d9098b-08-25-2026-15-54-30.pdf`

### Ticket 12, case `6b0cbc7b` (EMAIL)

TPA case number: `none`. Claim: `none`. Test: none (do not demo).

Subject: `AYA SOMPO - Reimbursement Claim Submission [ATOM MYANMAR LIMITED] [AYA/YGN/AYH/25000660] [Hsu Myat Pyae] CRM:0001033`

Body:

```
Dear Team,
We'd like to inform you that a claim is intimated for
[AYA/YGN/AYH/25000660] with below information.
Claimant Name Hsu Myat Pyae
Claimant Date of Birth 12/07/1999
Claimant Gender
Claimant NRC no or Passport no 12/DAGAYA(N)
Relationship with main policy holder
Claimant Member Reference ID
Phone Number 09123456789
Email Address testing12345.com.mm
NRC no or Passport no 184676966
Product Name AYA Health Insurance (non motor)
Type of Plan CAFETERIA PLAN
Policy Holder Name ATOM MYANMAR LIMITED
Policy Number AYA/YGN/AYH/25000660
Date of Birth (main policy holder)
Gender of the main policy holder
Policy Holder Member Reference ID C000075782
Inception Date 12/14/2025
Effective date 12/14/2025
Expiry Date 12/14/2026
Termination Date 12/14/2026
Submitted Date 8/25/2026 12:39 PM
Claim No CL/YGN/AYH/26027162
Case No AYA-CL-26034912
Claim Benefit Type Reimbursement
Type of patient Outpatient
Appointment Date / Visit Date 08/14/2026
Doctor Name Dr.Htet Aung Hlaing
Diagnosis အဖြေကိုဖတ်ပေး၍ ဆွေး‌ေနွးပေးခြင်း
Hospital Name Punhlaing Hospital
Estimate Amount 32,500
Hospitalization Day
Treatment is Outside False
Bank Name CB Bank
Bank Address South Dagon Branch
Bank Account Name Hsu Myat Pyae
Bank Account No 1234657678
AYASOMPO Health Plan AYA HEALTH CAFETERIA PLAN
Type of Plan CAFETERIA PLAN
SI Amount 165,000,000
```

Files:

- `E-Claim-Submission-NonMotor-AYAHealth-Eclaim-6a8d1325291ef27794d83633-08-25-2026-10-30-00.pdf`: `/mnt/c/client/ulink/claims/2026/12/15/6b0cbc7b-2711-4c0d-a130-70581cb12905/9bc823a3-bb3d-45e3-b3a2-d4c61bb59090/0-E-Claim-Submission-NonMotor-AYAHealth-Eclaim-6a8d1325291ef27794d83633-08-25-2026-10-30-00.pdf`
- `Claim-Notification-Non-Motor-Eclaim-08-26-2026-00-27.pdf`: `/mnt/c/client/ulink/claims/2026/12/15/6b0cbc7b-2711-4c0d-a130-70581cb12905/9bc823a3-bb3d-45e3-b3a2-d4c61bb59090/1-Claim-Notification-Non-Motor-Eclaim-08-26-2026-00-27.pdf`

### Ticket 13, case `2918f08e` (EMAIL)

TPA case number: `AYA-CL-26034912`. Claim: `none`. Test: 4.

Subject: `AYA SOMPO - Reimbursement Claim Submission [ATOM MYANMAR LIMITED] [AYA/YGN/AYH/25000660] [Hsu Myat Pyae] CRM:0001034`

Body:

```
Dear Team,
We'd like to inform you that a claim is intimated for
[AYA/YGN/AYH/25000660] with below information.
Claimant Name Hsu Myat Pyae
Claimant Date of Birth 12/07/1999
Claimant Gender
Claimant NRC no or Passport no 12/DAGAYA(N)
Relationship with main policy holder
Claimant Member Reference ID
Phone Number 09123456789
Email Address testing12345.com.mm
NRC no or Passport no 184676966
Product Name AYA Health Insurance (non motor)
Type of Plan CAFETERIA PLAN
Policy Holder Name ATOM MYANMAR LIMITED
Policy Number AYA/YGN/AYH/25000660
Date of Birth (main policy holder)
Gender of the main policy holder
Policy Holder Member Reference ID C000075782
Inception Date 12/14/2025
Effective date 12/14/2025
Expiry Date 12/14/2026
Termination Date 12/14/2026
Submitted Date 8/25/2026 12:39 PM
Claim No CL/YGN/AYH/26027162
Case No AYA-CL-26034912
Claim Benefit Type Reimbursement
Type of patient Outpatient
Appointment Date / Visit Date 08/14/2026
Doctor Name Dr.Htet Aung Hlaing
Diagnosis အဖြေကိုဖတ်ပေး၍ ဆွေး‌ေနွးပေးခြင်း
Hospital Name Punhlaing Hospital
Estimate Amount 32,500
Hospitalization Day
Treatment is Outside False
Bank Name CB Bank
Bank Address South Dagon Branch
Bank Account Name Hsu Myat Pyae
Bank Account No 1234657678
AYASOMPO Health Plan AYA HEALTH CAFETERIA PLAN
Type of Plan CAFETERIA PLAN
SI Amount 165,000,000
```

Files:

- `Claim-Notification-Non-Motor-Eclaim-08-26-2026-00-27.pdf`: `/mnt/c/client/ulink/claims/2026/12/15/2918f08e-1af1-431e-8ce6-aa9d6e187a5e/b4ecc18b-2e04-4605-8209-d66a1a54839e/0-Claim-Notification-Non-Motor-Eclaim-08-26-2026-00-27.pdf`
- `E-Claim-Submission-NonMotor-AYAHealth-Eclaim-6a8d8d16291ef27794d94145-08-25-2026-19-10-00.pdf`: `/mnt/c/client/ulink/claims/2026/12/15/2918f08e-1af1-431e-8ce6-aa9d6e187a5e/b4ecc18b-2e04-4605-8209-d66a1a54839e/1-E-Claim-Submission-NonMotor-AYAHealth-Eclaim-6a8d8d16291ef27794d94145-08-25-2026-19-10-00.pdf`

### Ticket 14, case `b73b2ae5` (EMAIL)

TPA case number: `AYA-CL-26035807`. Claim: `2612150002`. Test: 5.

Subject: `AYA SOMPO - Reimbursement Claim Submission [INTERNATIONAL RESCUE COMMITTEE (IRC)] [AYA/YGN/AYH/24000223] [Phyo Nyi Nyi Thant] CRM:0001619`

Body:

```
Dear Ulink Assist Team,
  We'd like to inform you that a claim is intimated for
[AYA/YGN/AYH/24000223] with below information.
  Claimant Name   Phyo Nyi Nyi Thant
  Claimant Date of Birth  07/19/1990
  Claimant Gender
  Claimant NRC no or Passport no  9/PaBaNa(Naing)162995
  Relationship with main policy holder
  Claimant Member Reference ID
  Phone Number    09888629918
  Email Address   phyonyinyithant@gmail.com
  NRC no or Passport no   0091
  Product Name    AYA Health Insurance (non motor)
  Type of Plan    CAFETERIA PLAN
  Policy Holder Name      INTERNATIONAL RESCUE COMMITTEE (IRC)
  Policy Number   AYA/YGN/AYH/24000223
  Date of Birth (main policy holder)
  Gender of the main policy holder
  Policy Holder Member Reference ID       C000097798
  Inception Date  08/01/2026
  Effective date  08/01/2026
  Expiry Date     08/01/2027
  Termination Date        07/31/2027
  Submitted Date  8/31/2026 7:25 AM
  Claim No        CL/YGN/AYH/26029138
  Case No AYA-CL-26035807
  Claim Benefit Type      Reimbursement
  Type of patient Outpatient
  Appointment Date / Visit Date   08/31/2026
  Doctor Name     Dr Khin Myo Oo
  Diagnosis       အမျိုးသမီး ကိုယ်၀န် ပြရင်း ကျွန်တော်ပါ ဆေးစစ်ဖိုံ
လိုအပ်လို့
  Hospital Name   Ar Yu International Hospital
  Estimate Amount 95,600
  Hospitalization Day
  Treatment is Outside    False
  Bank Name       AYA Bank
  Bank Address    YGN
  Bank Account Name       Phyo Nyi Nyi Thant
  Bank Account No 20028233800
  AYASOMPO Health Plan    AYA HEALTH CAFETERIA PLAN
  Type of Plan    CAFETERIA PLAN
  SI Amount       132,000,000
```

Files:

- `6aa0298d149e1f219254e4f8.cleaned.pdf`: `/mnt/c/client/ulink/claims/2026/12/15/b73b2ae5-bdda-4295-b564-5c81ef2eeb54/777003e6-7ff1-406f-8e62-6a77c5aa5e00/0-6aa0298d149e1f219254e4f8.cleaned.pdf`
- `Claim-Notification-Non-Motor-Eclaim-09-08-2026-15-28.pdf.pdf`: `/mnt/c/client/ulink/claims/2026/12/15/b73b2ae5-bdda-4295-b564-5c81ef2eeb54/777003e6-7ff1-406f-8e62-6a77c5aa5e00/1-Claim-Notification-Non-Motor-Eclaim-09-08-2026-15-28.pdf.pdf`
- `E-Claim-Submission-NonMotor-AYAHealth-Eclaim-6a952c5900aa742c21c6b4a7-08-31-2026-13-56-00.pdf.pdf`: `/mnt/c/client/ulink/claims/2026/12/15/b73b2ae5-bdda-4295-b564-5c81ef2eeb54/777003e6-7ff1-406f-8e62-6a77c5aa5e00/2-E-Claim-Submission-NonMotor-AYAHealth-Eclaim-6a952c5900aa742c21c6b4a7-08-31-2026-13-56-00.pdf.pdf`

### Ticket 15, case `ca406add` (EMAIL)

TPA case number: `AYA-CL-26034500`. Claim: `2612150003`. Test: 3 (blocked).

Subject: `AYA SOMPO - Reimbursement Claim Submission [IRRAWADDY GREEN TOWERS LIMITED] [AYA/YGN/AYH/25000570] [Kaung Nyan Linn] CRM:0001032`

Body:

```
Dear Ulink Assist Team,
  We'd like to inform you that a claim is intimated for
[AYA/YGN/AYH/25000570] with below information.
  Claimant Name   Mg Kaung Nyan Lynn
  Claimant Date of Birth  09/05/2017
  Claimant Gender
  Claimant NRC no or Passport no  12/OUKATA(N)166006
  Relationship with main policy holder
  Claimant Member Reference ID
  Phone Number    09798431424
  Email Address   modest14.mm@gmail.com
  NRC no or Passport no   106413401
  Product Name    AYA Health Insurance (non motor)
  Type of Plan    CAFETERIA PLAN
  Policy Holder Name      IRRAWADDY GREEN TOWERS LIMITED
  Policy Number   AYA/YGN/AYH/25000570
  Date of Birth (main policy holder)
  Gender of the main policy holder
  Policy Holder Member Reference ID       C00066052
  Inception Date  11/01/2025
  Effective date  11/01/2025
  Expiry Date     11/01/2026
  Termination Date        11/01/2026
  Submitted Date  8/23/2026 3:27 PM
  Claim No        CL/YGN/AYH/26026810
  Case No AYA-CL-26034500
  Claim Benefit Type      Reimbursement
  Type of patient Outpatient
  Appointment Date / Visit Date   08/21/2026
  Doctor Name     Dr.Daw Thanda
  Diagnosis       ဆေးပေး၊ ခြေထော က်ကြည့်၊ နှာခေါင်းကြည့်
  Hospital Name   Aryu
  Estimate Amount 103,000
  Hospitalization Day
  Treatment is Outside    False
  Bank Name       Kbz
  Bank Address    Yankin kbz
  Bank Account Name       me me win pe
  Bank Account No 12730102104946001
  AYASOMPO Health Plan    AYA HEALTH CAFETERIA PLAN
  Type of Plan    CAFETERIA PLAN
  SI Amount       55,000,000
```

Files:

- `Claim-Notification-Non-Motor-Eclaim-08-23-2026-15-47.pdf.pdf`: `/mnt/c/client/ulink/claims/2026/12/15/ca406add-092b-46c8-97fb-7011469570a4/0e7e14a6-9e18-495f-8d78-ee29aa2a0fd1/0-Claim-Notification-Non-Motor-Eclaim-08-23-2026-15-47.pdf.pdf`
- `E-Claim-Submission-NonMotor-AYAHealth-Eclaim-6a8b1178a284a54bb00c6262-08-23-2026-21-58-00.pdf.pdf`: `/mnt/c/client/ulink/claims/2026/12/15/ca406add-092b-46c8-97fb-7011469570a4/0e7e14a6-9e18-495f-8d78-ee29aa2a0fd1/1-E-Claim-Submission-NonMotor-AYAHealth-Eclaim-6a8b1178a284a54bb00c6262-08-23-2026-21-58-00.pdf.pdf`

### Ticket none, case `d47990e0` (API)

TPA case number: `AYA-CL-26043772`. Claim: `2610110032`. Test: 6, first try.

Files:

- `VSQAK15776.pdf`: `/mnt/c/client/ulink/claims/2026/12/16/api/API-AYA-CL-26043772/VSQAK15776/VSQAK15776.pdf`

### Ticket 16, case `146a7b49` (API)

TPA case number: `AYA-CL-26043392`. Claim: `2610080016`. Test: 6, 8, 10, 11.

An API case starts from IAS, not from an email. The message below is the member reply on ticket 16, with the test eye record.

Subject: `AYA Sompo claim 2610080016 — Additional documents required (Ref: AYA-CL-26043392)`

Body:

```
Dear AYA Sompo team,

 

  Please find attached the eye test record with the date of the eye examination (08 October 2026), as requested.

 

  Thank you,

  Phyo Phyo Han
```

Files:

- `eye_test_record_TEST.png`: `/mnt/c/client/ulink/claims/2026/12/16/146a7b49-a184-4948-9d23-98c8f53b9e37/4db43132-0c57-4936-880d-a1034ea2bbe2/0-eye_test_record_TEST.png`
- `VSQAJ15858.pdf`: `/mnt/c/client/ulink/claims/2026/12/16/api/API-AYA-CL-26043392/VSQAJ15858/VSQAJ15858.pdf`
- `UPLOAD-AYA-CL-26043392-2026-12-16T144711.pdf`: `/mnt/c/client/ulink/claims/2026/12/16/api/API-AYA-CL-26043392/upload/db830ee4-03d0-4314-bb0f-18cc2a2a4007.pdf`

### Ticket 17, case `84f9692a` (EMAIL)

TPA case number: `AYA-CL-26035660`. Claim: `none`. Test: none.

Subject: `AYA SOMPO - Reimbursement Claim Submission [ATOM MYANMAR LIMITED] [AYA/YGN/AYH/25000660] [Zay Yar Tun] CRM:0001603`

Body:

```
(empty)
```

Files:

- `Claim-Notification-Non-Motor-Eclaim-09-08-2026-15-05.pdf.pdf`: `/mnt/c/client/ulink/claims/2026/12/16/84f9692a-b338-4746-9565-8b1a185adf91/6cef741b-6f54-47f1-a7d0-ad4780f01668/0-Claim-Notification-Non-Motor-Eclaim-09-08-2026-15-05.pdf.pdf` (missing)
- `E-Claim-Submission-NonMotor-AYAHealth-Eclaim-6a94338935b6065d0b5ecaf6-08-30-2026-20-14-00.pdf.pdf`: `/mnt/c/client/ulink/claims/2026/12/16/84f9692a-b338-4746-9565-8b1a185adf91/6cef741b-6f54-47f1-a7d0-ad4780f01668/1-E-Claim-Submission-NonMotor-AYAHealth-Eclaim-6a94338935b6065d0b5ecaf6-08-30-2026-20-14-00.pdf.pdf` (missing)

The two files above are not on this machine. Another server stored this case. The same claim documents are in `docs/imp/demo/20260914/samples/1/documents/`.

### Ticket 18, case `3d39c70b` (EMAIL)

TPA case number: `none`. Claim: `none`. Test: agent check.

Subject: `AYA SOMPO - Reimbursement Claim Submission [TEST COMPANY] [AYA/YGN/AYH/25000570] [Test A unassigned] CRM:0009999`

Body:

```
Test A: new ticket, nobody assigned.
```

Files: none.

### Ticket 19, case `14c90e48` (EMAIL)

TPA case number: `none`. Claim: `none`. Test: agent check (do not demo).

Subject: `AYA SOMPO - Reimbursement Claim Submission [TEST COMPANY] [AYA/YGN/AYH/25000570] [Test B human] CRM:0009999`

Body:

```
Test B: new ticket, a person picks it up.
```

Files: none.
