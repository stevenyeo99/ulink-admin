const { ISSUES, FIELD_LABELS, JUDGMENT_CHECKLIST_LABELS, issueForFlag } = require('../document-checking/checklist');
const { MEMBER_ITEM_LABELS, ACCEPTABLE_MEMBER_ITEMS } = require('../member-verification/checks');
const { RESULT_LABELS } = require('../document-checking/resultLabels');
const { NOT_VERDICT_ITEMS } = require('../ai-feedback/corrections');

// The AI checklist page (SYSTEM_5 phase A, docs/imp/CR/SYSTEM_5/PRD/SYSTEM_5_PRD.md): every check the member check and
// the document check run, in plain words, for the owner, ULINK staff and developers. One entry per check code;
// tests/aiChecklistCatalog.test.js fails when a check produces a code that is not here.
//
// Written here: section (which paper it looks at, in the order the system runs), question (the check as a plain
// question), does, effect, usesAi (not shown on the page: owner, 2026-10-26), locked, fields, and onFail where the
// general "If it fails" text is not true. Read from the code, so the page cannot drift: label (the line's name
// on the case page), ifFails (the customer's sentence comes from the checklist's own issue text) and reviewerCan (from
// the correction panel's rules, ai-feedback/corrections.js).
//
// effect: 'stops' (a document check: the case is incomplete and the customer is asked; a member check: the case waits
// for a person), 'warning' (shown to the reviewer or the approver, never stops the case), 'info' (shown only), 'off'
// (in the code but not run). fields: the values a reviewer can correct that this check reads (FIELD_LABELS keys, or a
// VOUCHER_FIELDS key). locked: may never be switched off (phase B, PRD 4.5 — the owner confirms the list, Q1).

// In the order the system runs: the member check first, then the document check by paper, then what the AI read.
const SECTIONS = [
  { key: 'member', group: 'member', title: 'Member and policy (IAS)', intro: "The claim against the member's record in IAS." },
  { key: 'claimForm', group: 'document', title: 'Claim form', intro: 'What the claim form must give.' },
  { key: 'vouchers', group: 'document', title: 'Vouchers (invoices and receipts)', intro: 'What each voucher must show.' },
  { key: 'medicalRecord', group: 'document', title: 'Medical record', intro: 'The medical record, and whether it agrees with the claim form.' },
  { key: 'bank', group: 'document', title: 'Bank and payee', intro: 'Who is paid.' },
  { key: 'aiRead', group: 'document', title: 'What the AI read (information only)', intro: 'Shown on the case for the reviewer. These lines never stop a case.' },
];

const VOUCHER_FIELDS = { 'voucher.subtotal': 'Voucher amounts', 'voucher.date': 'Voucher dates', 'voucher.voucher_type': 'Voucher types' };
const BANK = ['bank.bank_name', 'bank.bank_account_name', 'bank.bank_account_number'];
const D = (code) => JUDGMENT_CHECKLIST_LABELS[code];

const CHECKS = [
  // Member check (modules/member-verification).
  { code: 'MEMBER_NOT_FOUND', section: 'member', question: 'Is the member in IAS?', label: 'Member found in IAS', effect: 'stops', locked: true,
    does: 'Looks up the member in IAS by NRC / passport and the treatment date (accident date, or the visit date).',
    fields: ['claimant.claimant_nrc_passport', 'claim.accident_date', 'claim.appointment_date'] },
  { code: 'COVERAGE_NOT_ACTIVE', section: 'member', question: 'Was the policy active on the treatment date?', label: 'Coverage active on the treatment date', effect: 'stops', locked: true,
    does: "The treatment date (accident date, or the visit date) must fall inside the member's coverage period in IAS. If no treatment date was read or IAS gives no coverage dates, the check cannot run and does not stop the case.",
    fields: ['claim.accident_date', 'claim.appointment_date'] },
  { code: 'THAILAND_PLAN_ONLY', section: 'member', question: 'Does the member have a plan other than a Thailand zone plan?', label: 'Plan for the claim', effect: 'stops', locked: true,
    does: "A claim never uses a Thailand zone plan. The system takes the member's first other plan in IAS for the coverage dates, the benefits, the balance and the claim. If IAS has only a Thailand zone plan, the case stops for a person." },
  { code: 'member:name', section: 'member', question: 'Does the claimant name match IAS?', label: MEMBER_ITEM_LABELS['member:name'], effect: 'stops', usesAi: true,
    does: "Compares the claimant name on the claim form with the member name in IAS. A title such as U, Ko, Mg, Daw or Ma, capitals and spaces are ignored, and the AI accepts another spelling of the same name. A different name or an unsure answer stops the case for a person, who marks it OK when it is right, for example a child's claim with the parent's NRC on the form.",
    fields: ['claimant.claimant_name'] },
  { code: 'member:dob', section: 'member', question: 'Does the date of birth match IAS?', label: MEMBER_ITEM_LABELS['member:dob'], effect: 'stops',
    does: 'The date of birth on the claim form must match the IAS record.', fields: ['claimant.claimant_dob'] },
  { code: 'member:ref_no', section: 'member', question: 'Is the claim form for the member of the IAS claim?', label: MEMBER_ITEM_LABELS['member:ref_no'], effect: 'stops',
    does: "API cases only. Compares the NRC / passport on the claim form with the member reference number of the claim in the IAS claim list. Letter case and spaces are ignored. A difference stops the case for a person, who marks it OK when it is right, for example a child's claim with the parent's NRC on the form.",
    fields: ['claimant.claimant_nrc_passport'] },
  { code: 'member:policy', section: 'member', question: 'Does the policy number match IAS?', label: MEMBER_ITEM_LABELS['member:policy'], effect: 'stops',
    does: 'The policy number on the claim form must match the IAS record.', fields: ['policy.policy_no'] },
  { code: 'member:bank', section: 'member', question: 'Do the bank details match IAS?', label: MEMBER_ITEM_LABELS['member:bank'], effect: 'warning',
    does: 'Compares the bank name, account holder and account number with the IAS record. A title such as U, Ko, Mg, Daw or Ma, capitals and spaces are ignored in the name. A difference is a warning only, because the IAS claim pays to the IAS account.',
    onFail: 'The case goes on, and the case page shows both values. It does not block STP.', fields: BANK },
  { code: 'member:bank_number', section: 'member', question: 'Is the account number the right length for the bank?', label: MEMBER_ITEM_LABELS['member:bank_number'], effect: 'stops',
    does: 'The account number on the claim form must have the number of digits its bank uses: AYA Bank 11, CB Bank 16, KBZ Bank 17, YOMA Bank 15, UAB Bank 15 or 16. Another bank is not checked.',
    fields: ['bank.bank_name', 'bank.bank_account_number'] },
  { code: 'member:balance', section: 'member', question: 'Is there enough balance for each voucher?', label: MEMBER_ITEM_LABELS['member:balance'], effect: 'stops', usesAi: true, locked: true,
    does: "Picks each voucher's benefit head, then compares each voucher amount with the member's remaining balance in IAS: the head, its benefit type and any combined limit, whichever is lowest. Vouchers that share a limit are added up. For glasses frames, lenses, eye exams and FOHG, IAS must also show at least one visit left this year." },
  { code: 'member:exclusion', section: 'member', question: 'Is the claim under a member or policy exclusion in IAS?', label: MEMBER_ITEM_LABELS['member:exclusion'], effect: 'stops', usesAi: true,
    does: "Reads the exclusions IAS holds for this member and this policy period, and judges by meaning whether the claim falls under one. Only exclusions dated on or before the treatment count. A likely match or an unsure answer stops the case for a person. Each line says whether the exclusion is at member or policy level." },
  { code: 'member:same_date_claim', section: 'member', question: 'Does IAS already have a claim with the same incurred date?', label: MEMBER_ITEM_LABELS['member:same_date_claim'], effect: 'stops',
    does: "Asks IAS for the member's claims in the coverage period and compares their incurred dates with this claim's visit date and each voucher date, whatever the claim's status. The claim being checked is left out by its claim number. An email case also matches an IAS claim with its own TPA case number, whatever the date. A match stops the case for a person." },
  // item: the member finding it raises (SYSTEM_5 contract exclusion), whose reason code is this check's code.
  { code: 'POSSIBLE_EXCLUSION', item: 'member:contract_exclusion', section: 'member', question: 'Could the diagnosis be excluded by the policy contract?', label: 'Possible policy contract exclusion', effect: 'stops', usesAi: true,
    does: 'Compares the diagnosis and the treatment with the exclusion clauses of the policy contract (not the member or policy exclusions in IAS). A possible match, with the AI\'s confidence and reason, waits for a person. It is never a rejection.' },
  { code: 'BENEFIT_NOT_ELIGIBLE', section: 'member', question: "Is the benefit type in the member's plan?", label: 'Benefit not eligible', effect: 'warning',
    does: "The claim's benefit type must be one of the benefit types in the member's IAS plan." },

  // Claim form.
  { code: 'MISSING_MANDATORY_FIELD', section: 'claimForm', question: 'Are all the required fields filled in?', label: 'One line per field, for example "Bank Information: Account Number"', effect: 'stops',
    does: 'Each required claim form field must be read: case number, policy, claimant, claim and bank details, and the customer signature.',
    fields: ['claimant.claimant_name', 'claimant.claimant_dob', 'claimant.claimant_nrc_passport', 'policy.policy_no', 'claim.appointment_date',
      'medical.hospital_or_clinic_name', 'claim.total_claim_amount', ...BANK] },
  { code: 'INCOMPLETE_CLAIM_FORM', section: 'claimForm', question: 'Does the claim form describe the illness and the treatment?', label: ISSUES.INCOMPLETE_CLAIM_FORM, effect: 'stops',
    does: 'Section B of the claim form must describe the illness or injury, or the treatment.',
    fields: ['medical.detail_of_illness_injury', 'medical.full_description_of_treatment'] },

  // Vouchers.
  { code: 'MISSING_VOUCHER', section: 'vouchers', question: 'Is there a voucher?', label: ISSUES.MISSING_VOUCHER, effect: 'stops', locked: true,
    does: 'At least one voucher or invoice must be attached.' },
  { code: 'UNCLEAR_VOUCHER', section: 'vouchers', question: 'Can each voucher be read?', label: ISSUES.UNCLEAR_VOUCHER, effect: 'stops',
    does: 'Each voucher must be clear enough to read its key details.' },
  { code: 'INCORRECT_VOUCHER', section: 'vouchers', question: 'Is each voucher stamped or signed?', label: ISSUES.INCORRECT_VOUCHER, effect: 'stops',
    does: "Each voucher must have a clinic or hospital letterhead or stamp, or the doctor's signature with the doctor's stamp." },
  { code: 'MISSING_VOUCHER_BREAKDOWN', section: 'vouchers', question: 'Does a pharmacy voucher list each medicine?', label: ISSUES.MISSING_VOUCHER_BREAKDOWN, effect: 'stops',
    does: 'A pharmacy voucher must show a line-by-line breakdown of the medicines.', fields: ['voucher.voucher_type'] },
  { code: 'VOUCHER_AMOUNT_MISMATCH', section: 'vouchers', question: 'Do the vouchers add up to the claimed amount?', label: ISSUES.VOUCHER_AMOUNT_MISMATCH, effect: 'stops',
    does: 'The voucher amounts must add up to the claimed amount on the claim form.', fields: ['voucher.subtotal', 'claim.total_claim_amount'] },
  { code: 'INVOICE_NAME_INCONSISTENT', section: 'vouchers', question: 'Is the claimant the patient on each voucher?', label: D('INVOICE_NAME_INCONSISTENT'), effect: 'stops', usesAi: true,
    does: 'Compares the claimant name on the claim form with the patient name on each voucher. Vouchers with no name are left out. Not compared on a claim for a child.',
    fields: ['claimant.claimant_name'] },
  { code: 'INVOICE_DATE_INCONSISTENT', section: 'vouchers', question: 'Does each voucher date match the medical record date?', label: RESULT_LABELS.INVOICE_DATE_INCONSISTENT.pass, effect: 'stops',
    does: "Each voucher date must match the medical record date, or the date of another doctor's note within 30 days of it (a claim with two visits). One exception: a lab or imaging voucher (no consultation or doctor fee) dated after the visit passes when the doctor's note gives a follow-up period, such as \"1 week\", and the voucher is inside it. Without a period, or when the AI is unsure, a person decides.",
    fields: ['voucher.date', 'medical_record.date', 'medical_record.follow_up'] },

  // Medical record.
  { code: 'NO_MEDICAL_REPORT', section: 'medicalRecord', question: 'Is there a medical record?', label: ISSUES.NO_MEDICAL_REPORT, effect: 'stops',
    does: "A medical record or doctor's record must be attached." },
  { code: 'INCOMPLETE_MEDICAL_REPORT', section: 'medicalRecord', question: 'Can the medical record be read?', label: ISSUES.INCOMPLETE_MEDICAL_REPORT, effect: 'stops',
    does: 'The medical record must be clear enough to read.' },
  { code: 'EYE_TEST_SLIP_UNDATED', section: 'medicalRecord', question: 'Is the eye test slip dated?', label: ISSUES.EYE_TEST_SLIP_UNDATED, effect: 'stops',
    does: 'If there is an eye test slip, it must show the treatment date. Shown only on claims with an eye test slip.' },
  { code: 'TREATMENT_DATE_INCONSISTENT', section: 'medicalRecord', question: 'Does the treatment date match the medical record?', label: RESULT_LABELS.TREATMENT_DATE_INCONSISTENT.pass, effect: 'stops',
    does: "The claim date (accident date, or the visit date) must match the medical record date, or the date of another doctor's note within 30 days of it that also has a voucher (a claim with two visits). It also passes when it is the date of a lab or imaging voucher that the doctor's follow-up period explains.",
    fields: ['claim.accident_date', 'claim.appointment_date', 'medical_record.date'] },
  { code: 'PATIENT_NAME_INCONSISTENT', section: 'medicalRecord', question: 'Is the claimant the patient on the medical record?', label: D('PATIENT_NAME_INCONSISTENT'), effect: 'stops', usesAi: true,
    does: 'Compares the claimant name on the claim form with the patient name on the medical record.', fields: ['claimant.claimant_name'] },
  { code: 'HOSPITAL_NAME_INCONSISTENT', section: 'medicalRecord', question: 'Is it the same hospital or clinic?', label: D('HOSPITAL_NAME_INCONSISTENT'), effect: 'stops', usesAi: true,
    does: 'Compares the hospital or clinic on the medical record with the one on each voucher (not a pharmacy or optical receipt, which can come from another shop). If they agree, it passes, even when the claim form names another hospital, and IAS gets the medical record name. If no voucher has a hospital name, it compares the claim form with the medical record.', fields: ['medical.hospital_or_clinic_name'] },
  { code: 'PROVIDER_NAME_INCONSISTENT', section: 'medicalRecord', question: 'Is it the same doctor?', label: D('PROVIDER_NAME_INCONSISTENT'), effect: 'off', usesAi: true,
    does: 'Would compare the doctor name on the claim form with the medical record. Off in the code because it flagged real, complete claims.' },
  { code: 'DIAGNOSIS_TREATMENT_INCONSISTENT', section: 'medicalRecord', question: 'Does the medical record support the diagnosis?', label: D('DIAGNOSIS_TREATMENT_INCONSISTENT'), effect: 'off', usesAi: true,
    does: 'Would check that the medical record supports the diagnosis on the claim form. Off in the code because it flagged real, complete claims.' },

  // Bank and payee.
  { code: 'MISSING_BANK_INFO', section: 'bank', question: 'Are the bank details given?', label: ISSUES.MISSING_BANK_INFO, effect: 'stops',
    does: 'Fails when the bank name, the account holder and the account number are all missing. One missing field is caught by the required fields check.', fields: BANK },
  { code: 'DELEGATION_LETTER_REQUIRED', section: 'bank', question: 'Is the claimant paid, or is there a delegation letter?', label: D('DELEGATION_LETTER_REQUIRED'), effect: 'stops', usesAi: true,
    does: 'Compares the claimant name with the bank account holder. A different person needs a delegation letter. Not asked on a claim for a child, which is paid to a parent.',
    fields: ['claimant.claimant_name', 'bank.bank_account_name'] },
  { code: 'DELEGATION_PAYEE_INCONSISTENT', section: 'bank', question: 'Does the delegation letter name the account holder?', label: D('DELEGATION_PAYEE_INCONSISTENT'), effect: 'stops', usesAi: true,
    does: 'Compares the payee named on the delegation letter with the bank account holder.', fields: ['bank.bank_account_name'] },

  // What the AI read (information lines).
  { code: 'DOCUMENT_LIST', section: 'aiRead', question: 'Which documents were found?', label: 'Documents found', effect: 'info', usesAi: true,
    does: 'The kind and date of each page the AI found.' },
  { code: 'DOCUMENT_DATES', section: 'aiRead', question: 'Are the medical documents dated?', label: 'Medical documents dated', effect: 'info', usesAi: true,
    does: 'Whether each medical document found has a date.' },
  { code: 'REPLY_DIFFERENCES', section: 'aiRead', question: "Do the customer's new documents agree with the claim?", label: "The customer's new documents agree with the claim", effect: 'info',
    does: 'After a reply with documents: a value that the new documents show differently, or a new voucher. The claim keeps the value it had.',
    onFail: 'The case waits for a person, who keeps the claim as it is, revises the value or removes the voucher.' },
  { code: 'BENEFIT_TYPE', section: 'aiRead', question: 'Which benefit type do the documents show?', label: 'Benefit type', effect: 'info', usesAi: true,
    does: 'The benefit type that the documents show, next to the one on the claim form.' },
  { code: 'VITAMIN_OR_SUPPLEMENT', section: 'aiRead', question: 'Are there vitamins or supplements on the vouchers?', label: RESULT_LABELS.VITAMIN_OR_SUPPLEMENT.pass, effect: 'info', usesAi: true,
    does: 'Lists the vitamin and supplement lines on each voucher.',
    onFail: 'If the System settings switch for vitamins is on, the claim does not go STP: a person approves it. The case goes on.' },
  { code: 'VALUE_FORMAT', section: 'aiRead', question: 'Do the values read look valid?', label: 'Values read look valid', effect: 'info',
    does: 'Checks the format of the values read (NRC, dates, amounts, bank account number) and the voucher lines against the voucher amount.',
    onFail: 'The value is marked unsure for a person. If the System settings hold switches are on, the case waits for a person.' },
  { code: 'FIELDS_READ', section: 'aiRead', question: 'How sure was the AI of what it read?', label: 'Key values read clearly', effect: 'info', usesAi: true,
    does: 'How sure the AI was of each key value. At or below the confidence threshold (System settings), the value is unsure.',
    onFail: 'The value is marked unsure for a person. If the System settings hold switches are on, the case waits for a person. A medical record date that does not agree with the photo of its page always waits for a person.' },
];

// Risk if you mark it OK (SYSTEM_5 review actions, owner 2026-10-27): shown on the review page next to each finding and in
// the decision card, so a reviewer knows what a Mark OK, a bypass or a "let it go on" can cost. Every check that can stop a
// case or warn has one (tests/reviewReasons.test.js). Wording for the owner's review.
const RISK_IF_OK = {
  MEMBER_NOT_FOUND: 'IAS has no member for this NRC / passport and date, so no IAS claim can be made. Correct the NRC / passport or the treatment date instead.',
  THAILAND_PLAN_ONLY: 'The member has no plan the claim can use, so no IAS claim can be made. Add the right plan in IAS instead.',
  COVERAGE_NOT_ACTIVE: 'The claim may be paid for a treatment outside the coverage period.',
  'member:name': 'The claim may be for another person, such as a child of the member, and be paid under the wrong member.',
  'member:dob': 'The claim may be for another person, or the IAS record may be wrong. If IAS is wrong, fix IAS.',
  'member:policy': 'The claim may go to the wrong policy.',
  'member:ref_no': "The documents may be another member's, so the claim may be paid for the wrong person.",
  'member:bank_number': 'The payment may fail or go to the wrong account. Mark OK only when the number on the claim form is right.',
  'member:bank': 'Low: the IAS claim pays to the IAS account. If the customer gave a new account, IAS must be updated.',
  'member:balance': 'The claim may pay more than the member has left. A bypassed claim never goes STP, and the approver decides.',
  'member:exclusion': 'The claim may be paid for something that IAS excludes for this member or policy. A bypassed claim never goes STP.',
  'member:same_date_claim': 'The same treatment may be paid twice. A bypassed claim never goes STP.',
  POSSIBLE_EXCLUSION: '"Does not apply" keeps STP possible: if the clause does apply, an excluded condition may be paid automatically. "Let it go on" never goes STP.',
  BENEFIT_NOT_ELIGIBLE: "The claim may be for a benefit that the member's plan does not cover.",
  MISSING_MANDATORY_FIELD: 'The IAS claim may go with a value missing, and the customer is not asked for it.',
  INCOMPLETE_CLAIM_FORM: "The diagnosis and the benefit are picked without the customer's description.",
  MISSING_VOUCHER: 'No voucher proves the claimed amount.',
  UNCLEAR_VOUCHER: 'An amount or a date may be misread, and the wrong amount may be paid.',
  INCORRECT_VOUCHER: 'The voucher may not come from a real clinic or doctor.',
  MISSING_VOUCHER_BREAKDOWN: 'Medicines that are not covered, such as vitamins, may be paid.',
  VOUCHER_AMOUNT_MISMATCH: 'The claim may pay an amount that the vouchers do not prove.',
  INVOICE_NAME_INCONSISTENT: 'The voucher may be for another patient.',
  INVOICE_DATE_INCONSISTENT: 'The voucher may be for another visit than the medical record shows.',
  NO_MEDICAL_REPORT: 'No doctor confirms the diagnosis.',
  INCOMPLETE_MEDICAL_REPORT: 'The diagnosis may be read wrong, and the wrong diagnosis code may go to IAS.',
  EYE_TEST_SLIP_UNDATED: 'The eye test may be outside the coverage period.',
  TREATMENT_DATE_INCONSISTENT: 'The coverage and the balance may be checked on the wrong date.',
  PATIENT_NAME_INCONSISTENT: 'The medical record may be for another patient.',
  HOSPITAL_NAME_INCONSISTENT: 'The claim may be for a visit at another hospital than the documents show. IAS gets the medical record hospital.',
  MISSING_BANK_INFO: 'Low: the IAS claim pays to the IAS account. Make sure that IAS has an account for the member.',
  DELEGATION_LETTER_REQUIRED: "Another person may claim the money without the member's written consent.",
  DELEGATION_PAYEE_INCONSISTENT: 'The letter may authorize another person than the account holder.',
};

// What happens when the check fails. A document check's customer sentence is the checklist's own issue text.
function ifFails(check) {
  if (check.effect === 'off') return null;
  if (check.onFail) return check.onFail;
  if (check.effect === 'info') return 'Nothing: shown on the case only.';
  if (check.effect === 'warning') return 'The case goes on. The reviewer or the approver sees the warning.';
  if (check.section === 'member') return 'The case waits for a person (member review). The customer is not emailed.';
  const sentence = ISSUES[check.code] || issueForFlag({ code: check.code, field: 'Account Number' });
  return `The case is incomplete and the customer is asked${check.code === 'MISSING_MANDATORY_FIELD' ? ', for example' : ''}: "${sentence}"`;
}

// What a person can do about this check on a case (ai-feedback/corrections.js correctionOptions).
function reviewerActions(check) {
  const actions = [];
  // Same rule as correctionOptions: a document line is a verdict unless NOT_VERDICT_ITEMS lists it. A check that is off
  // never has a pass or fail, so it is never offered.
  const isVerdict = check.section === 'member'
    ? ACCEPTABLE_MEMBER_ITEMS.has(check.item ?? check.code)
    : check.effect !== 'off' && !NOT_VERDICT_ITEMS.has(check.code);
  // The balance and exclusion findings' only action is a bypass with a reason (SYSTEM_5) — the same mark OK.
  if (isVerdict) actions.push(['member:balance', 'member:exclusion', 'member:same_date_claim'].includes(check.code) ? 'Bypass (with a reason)' : 'Mark passed');
  // A policy contract exclusion that applies can also go on as an exception (SYSTEM_5 contract exclusion).
  if (isVerdict && check.item === 'member:contract_exclusion') actions.push('Let it go on (with a reason, no STP)');
  if (isVerdict && check.section !== 'member' && ISSUES[check.code]) actions.push('Mark failed');
  const fields = (check.fields || []).map((key) => FIELD_LABELS[key] || VOUCHER_FIELDS[key]).filter(Boolean);
  if (fields.length) actions.push(`Correct: ${fields.join(', ')}`);
  return actions;
}

// Built once: the list does not change while the API runs.
const CATALOG = CHECKS.map(({ fields, onFail, ...check }) => ({
  usesAi: false, locked: false, ...check,
  group: SECTIONS.find((s) => s.key === check.section).group,
  ifFails: ifFails({ ...check, onFail }),
  riskIfOk: RISK_IF_OK[check.code] ?? null,
  reviewerCan: reviewerActions({ ...check, fields }),
}));

function catalog() {
  return { sections: SECTIONS, checks: CATALOG };
}

module.exports = { CHECKS, SECTIONS, RISK_IF_OK, catalog };
