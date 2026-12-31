// modules/freshdesk-ticket-update + channels/freshdeskChannel.js updateTicket: the ticket follows the email case.
jest.mock('../config', () => ({ channel: { driver: 'freshdesk' }, freshdesk: { domain: 'x.freshdesk.com', apiKey: 'k' } }));
jest.mock('../db/models', () => ({ EmailMessage: {}, Case: {}, EmailThread: {}, ApiCaseStep: {} }));
const { ticketUpdateFor, newTicketFor, statusSent, newestBarcode } = require('../modules/freshdesk-ticket-update/service');
const { updateTicket } = require('../channels/freshdeskChannel');

const extractedFields = {
  claim: { insurer_case_number: 'AYA-CL-26034880', total_claim_amount: '20000.4' },
  policy: { issue_no: 'CL/YGN/AYH/26027127', policy_no: 'P-1', company_name: 'IRRAWADDY GREEN TOWERS LIMITED', policy_holder_name: 'Daw Hla' },
  claimant: { claimant_name: 'Mg Mg' },
  bank: { bank_name: 'KBZ', bank_account_name: 'Mg Mg', bank_account_number: '123' },
};
const submitted = (...types) => ({ iasClaimPayload: { Items: types.map((BenefitType) => ({ BenefitType })) }, iasClaimResult: { ok: true } });
const caseAt = (currentStatus, more = {}) => ({ currentStatus, extractedFields, ...more });
// 2026-12-01T18:00Z is 2026-12-02 00:30 in Myanmar (UTC+6:30).
const facts = { receivedAt: new Date('2026-12-01T18:00:00Z'), completedAt: new Date('2026-12-03T02:00:00Z') };

it('maps the four case statuses to the ULINK ticket statuses and leaves the others alone', () => {
  expect(ticketUpdateFor(caseAt('MEMBER_REVIEW_REQUIRED')).status).toBe('JD2-Voided');
  expect(ticketUpdateFor(caseAt('INCOMPLETE')).status).toBe('JD1-Pending Doc');
  expect(ticketUpdateFor(caseAt('CLAIM_CREATED')).status).toBe('JD2-Pending Approval');
  expect(ticketUpdateFor(caseAt('CSR_SENT')).status).toBe('JD3-Approved');
  for (const other of ['RECOGNIZED', 'READY_FOR_DOCUMENT_CHECKING', 'DOCUMENTS_REVIEW', 'MEMBER_VERIFIED', 'DOCUMENTS_UPLOADED']) {
    expect(ticketUpdateFor(caseAt(other)).status).toBeNull();
  }
});

it('sends the ticket status only once per time the case reaches it, so a status Ops set later stays', () => {
  expect(ticketUpdateFor(caseAt('CLAIM_CREATED'), { statusSent: false }).status).toBe('JD2-Pending Approval');
  const again = ticketUpdateFor(caseAt('CLAIM_CREATED', { claimNo: 'CL-9' }), { statusSent: true });
  expect(again.status).toBeNull();
  expect(again.fields.cf_claim_number).toBe('CL-9');
});

it('knows the status went out, until the case reaches it again; a member review recheck is not a new arrival', () => {
  const event = (blockName, prevStatus, newStatus) => ({ blockName, prevStatus, newStatus });
  const reached = event('member-verification', 'RECOGNIZED', 'MEMBER_REVIEW_REQUIRED');
  const sent = event('freshdesk-ticket-update', 'MEMBER_REVIEW_REQUIRED', 'MEMBER_REVIEW_REQUIRED');
  const recheck = event('member-verification', 'MEMBER_REVIEW_REQUIRED', 'MEMBER_REVIEW_REQUIRED');
  expect(statusSent([reached], 'MEMBER_REVIEW_REQUIRED')).toBe(false);
  expect(statusSent([reached, sent], 'MEMBER_REVIEW_REQUIRED')).toBe(true);
  expect(statusSent([reached, sent, recheck], 'MEMBER_REVIEW_REQUIRED')).toBe(true);
  const reachedAgain = event('member-verification', 'READY_FOR_DOCUMENT_READING', 'MEMBER_REVIEW_REQUIRED');
  expect(statusSent([reached, sent, reachedAgain], 'MEMBER_REVIEW_REQUIRED')).toBe(false);
});

it('marks the ticket as a claim submission once the case is recognized', () => {
  expect(ticketUpdateFor(caseAt('READY_FOR_DOCUMENT_READING')).type).toBeNull();
  expect(ticketUpdateFor(caseAt('NOT_RECOGNIZED'), facts)).toEqual({ status: null, type: null, fields: {} });
  expect(ticketUpdateFor(caseAt('MANUAL_REVIEW'), facts)).toEqual({ status: null, type: null, fields: {} });
  expect(ticketUpdateFor(caseAt('RECOGNIZED')).type).toBe('Claim Submission');
});

it('fills each field once its source has a value', () => {
  expect(ticketUpdateFor(caseAt('RECOGNIZED'), { receivedAt: facts.receivedAt }).fields).toEqual({
    cf_company_name: null,
    cf_member_name: null,
    cf_policy_number: 'P-1',
    cf_ayasompo_case_number: 'AYA-CL-26034880',
    cf_ayasompo_claim_number: 'CL/YGN/AYH/26027127',
    cf_claimant_name: 'Mg Mg',
    cf_name_of_the_bank: 'KBZ',
    cf_name_of_bank_account_holder: 'Mg Mg',
    cf_bank_account_number: '123',
    cf_claim_amount: 20000,
    cf_approved_claim_amount: null,
    cf_claim_submitted_date: '2026-12-02',
    cf_complete_claim_date: null,
    cf_dental_or_vision: null,
    cf_no_of_documents: null,
    cf_claims_uploaded_date: null,
    cf_case_uploaded_by: null,
    cf_console_barcode: null,
    cf_claim_number: null,
    cf_case_done_by: null,
    cf_case_approved_by: null,
  });

  const created = ticketUpdateFor(caseAt('CLAIM_CREATED', {
    ...submitted('DT'),
    consoleUploadResult: { pageCount: 7, completedAt: '2026-12-03T03:00:00Z' },
    claimNo: 'CL-9',
  }), facts).fields;
  expect(created).toMatchObject({
    cf_complete_claim_date: '2026-12-03',
    cf_dental_or_vision: 'Dental Claim',
    cf_no_of_documents: 7,
    cf_claims_uploaded_date: '2026-12-03',
    cf_case_uploaded_by: 'STPAI',
    cf_claim_number: 'CL-9',
    cf_case_done_by: 'STPAI',
    cf_case_approved_by: null,
  });
  expect(ticketUpdateFor(caseAt('CSR_SENT', { claimNo: 'CL-9' }), facts).fields.cf_case_approved_by).toBe('STPAI');
  expect(ticketUpdateFor(caseAt('CLAIM_APPROVED', { claimNo: 'CL-9' }), facts).fields.cf_case_approved_by).toBe('STPAI');
});

// Mandatory for agents in ULINK production (owner, 2026-12-31): LOG Amount 0, Console Barcode NA until there is one.
it('gives the newest console barcode, and 0 / NA for a ticket field that is empty', () => {
  const barcodes = [{ barcodeId: 'B2', createdAt: '2026-12-03T04:00:00Z' }, { barcodeId: 'B1', createdAt: '2026-12-03T03:00:00Z' }];
  expect(newestBarcode(barcodes)).toBe('B2');
  expect(newestBarcode([])).toBeNull();
  const email = ticketUpdateFor(caseAt('CLAIM_CREATED', { consoleBarcode: 'B1', consoleUploadResult: { barcodes } }));
  expect(email.fields.cf_console_barcode).toBe('B2');
  expect(email.whenEmpty).toMatchObject({ cf_log_amount: '0', cf_console_barcode: 'NA' });
  expect(ticketUpdateFor(caseAt('CLAIM_CREATED', { consoleBarcode: 'F1' })).fields.cf_console_barcode).toBe('F1'); // folder method
  expect(ticketUpdateFor({ ...caseAt('API_CLAIM_REVISED'), source: 'API', recognizedType: 'x' }, { barcode: 'A9' }).fields.cf_console_barcode).toBe('A9');
});

it('names the company and policy holder from the form, by the IAS policy holder type', () => {
  const withType = (type) => caseAt('MEMBER_VERIFIED', { iasMemberInfoResponse: { payload: { policyholder: { SCMA_OID_POHO_TYPE: type } } } });
  const names = (type) => {
    const { cf_company_name: company, cf_member_name: holder } = ticketUpdateFor(withType(type)).fields;
    return [company, holder];
  };
  expect(names('POHO_TYPE_I')).toEqual(['AYAS', 'Daw Hla']);
  expect(names('POHO_TYPE_G')).toEqual(['IRRAWADDY GREEN TOWERS LIMITED', 'IRRAWADDY GREEN TOWERS LIMITED']);
  expect(names('POHO_TYPE_E')).toEqual(['IRRAWADDY GREEN TOWERS LIMITED', 'IRRAWADDY GREEN TOWERS LIMITED']);
  expect(names(undefined)).toEqual([null, null]);
});

it('writes what IAS paid (payAmt), for STP at submit and non-STP once JD3 approved it', () => {
  // Sequelize gives a DECIMAL column as a string.
  expect(ticketUpdateFor(caseAt('CLAIM_CREATED', { isStp: true, claimNo: 'CL-9', payAmt: '18800.40' })).fields.cf_approved_claim_amount).toBe(18800);
  expect(ticketUpdateFor(caseAt('CLAIM_CREATED', { isStp: false, claimNo: 'CL-9' })).fields.cf_approved_claim_amount).toBeNull();
  expect(ticketUpdateFor(caseAt('CLAIM_APPROVED', { isStp: false, claimNo: 'CL-9', payAmt: '0.00' })).fields.cf_approved_claim_amount).toBe(0);
});

it('sets JD3-Approved once JD3 approved a non-STP claim in IAS', () => {
  expect(ticketUpdateFor(caseAt('CLAIM_APPROVED')).status).toBe('JD3-Approved');
});

it('sets JD3-Rejected when IAS paid nothing, STP or non-STP, email or API', () => {
  expect(ticketUpdateFor(caseAt('CLAIM_APPROVED', { payAmt: '0.00' })).status).toBe('JD3-Rejected');
  expect(ticketUpdateFor(caseAt('CLAIM_CREATED', { isStp: true, payAmt: 0 })).status).toBe('JD3-Rejected');
  expect(ticketUpdateFor({ ...caseAt('API_CSR_SENT', { payAmt: 0 }), source: 'API', recognizedType: 'x' }).status).toBe('JD3-Rejected');
  expect(ticketUpdateFor(caseAt('CLAIM_CREATED', { payAmt: null })).status).toBe('JD2-Pending Approval');
  expect(ticketUpdateFor(caseAt('CSR_SENT', { payAmt: '150000.00' })).status).toBe('JD3-Approved');
  expect(ticketUpdateFor(caseAt('MEMBER_VERIFIED', { payAmt: 0 })).status).toBeNull();
});

it('takes Dental or Vision from the claim submitted to IAS, never from the document check', () => {
  const field = (more) => ticketUpdateFor(caseAt('CLAIM_CREATED', more)).fields.cf_dental_or_vision;
  // Claim 2612220001: the document check said OP, the claim went to IAS as DT.
  const documentCheckResult = { checklist: [{ code: 'BENEFIT_TYPE', benefitType: { code: 'OP' } }] };
  expect(field({ documentCheckResult, ...submitted('DT') })).toBe('Dental Claim');
  expect(field(submitted('VS'))).toBe('Vision Claim');
  expect(field(submitted('OP', 'DT'))).toBe('Dental Claim');
  expect(field(submitted('OP'))).toBe('None');
  expect(field(submitted('OP', null))).toBeNull(); // an unsure pick is sent with no type: unknown, not None
  expect(field(submitted(null, 'VS'))).toBe('Vision Claim');
  expect(field(submitted())).toBeNull();
  expect(field({ documentCheckResult })).toBeNull();
  expect(field({ ...submitted('DT'), iasClaimResult: null })).toBeNull(); // prepared, not submitted yet
  expect(ticketUpdateFor({ ...caseAt('API_CLAIM_REVISED', submitted('DT')), source: 'API', recognizedType: 'x' }).fields.cf_dental_or_vision).toBe('Dental Claim');
});

describe('an API case with a ticket (API_TICKET_PLAN.md Phase 2)', () => {
  const apiAt = (currentStatus, more = {}) => ({ source: 'API', currentStatus, recognizedType: 'ayas_member_claim', tpaCaseNumber: 'AYA-CL-26043392', claimNo: '2610080016', extractedFields, ...more });
  const apiFacts = { completedAt: new Date('2026-12-03T02:00:00Z'), submittedDate: '2026-10-08', pageCount: 9 };

  it('maps the API statuses the owner chose and leaves the others alone', () => {
    expect(ticketUpdateFor(apiAt('API_INCOMPLETE')).status).toBe('JD1-Pending Doc');
    expect(ticketUpdateFor(apiAt('API_CLAIM_SUSPENDED')).status).toBe('JD1-Pending Doc');
    expect(ticketUpdateFor(apiAt('API_CLAIM_REVISED')).status).toBe('JD2-Pending Approval');
    expect(ticketUpdateFor(apiAt('API_CSR_SENT')).status).toBe('JD3-Approved');
    expect(ticketUpdateFor(apiAt('API_CLAIM_APPROVED')).status).toBe('JD3-Approved');
    for (const other of ['API_DOCUMENTS_REVIEW', 'API_MEMBER_REVIEW_REQUIRED', 'API_AWAITING_CSR', 'API_CLAIM_REVISION_FAILED', 'INCOMPLETE']) {
      expect(ticketUpdateFor(apiAt(other)).status).toBeNull();
    }
    expect(ticketUpdateFor(apiAt('API_INCOMPLETE'), { statusSent: true }).status).toBeNull();
  });

  it('gives no type or fields before the claim is read', () => {
    const none = { status: null, type: null, fields: {} };
    expect(ticketUpdateFor(apiAt('API_NO_DOCUMENTS', { recognizedType: undefined }), apiFacts)).toEqual(none);
    expect(ticketUpdateFor(apiAt('API_REQUEST_REVIEW', { recognizedType: undefined }), apiFacts)).toEqual(none);
    expect(ticketUpdateFor(apiAt('API_MANUAL_REVIEW'), apiFacts)).toEqual(none);
    expect(ticketUpdateFor(apiAt('API_REQUEST_REVIEW'), apiFacts).type).toBe('Claim Submission'); // a request after the reading
  });

  it('fills the fields with the API values where the email meaning does not carry over', () => {
    const { fields } = ticketUpdateFor(apiAt('API_INCOMPLETE'), apiFacts);
    expect(fields).toMatchObject({
      cf_ayasompo_case_number: 'AYA-CL-26043392',
      cf_claim_submitted_date: '2026-10-08',
      cf_complete_claim_date: '2026-12-03',
      cf_no_of_documents: 9,
      cf_claims_uploaded_date: null,
      cf_case_uploaded_by: null,
      cf_claim_number: '2610080016',
      cf_case_done_by: null,
      cf_case_approved_by: null,
      cf_claimant_name: 'Mg Mg',
      cf_bank_account_number: '123',
    });
    expect(ticketUpdateFor(apiAt('API_CLAIM_REVISED'), apiFacts).fields.cf_case_done_by).toBe('STPAI');
    const approved = ticketUpdateFor(apiAt('API_CLAIM_APPROVED', { payAmt: '145000' }), apiFacts).fields;
    expect(approved).toMatchObject({ cf_case_done_by: 'STPAI', cf_case_approved_by: 'STPAI', cf_approved_claim_amount: 145000 });
  });
});

// Mandatory for agents on the ULINK production account (read 2026-12-31), without the ones the channel sends itself.
describe('a new ticket for an API request', () => {
  const MANDATORY = ['cf_company_name', 'cf_member_name', 'cf_policy_number', 'cf_claimant_name', 'cf_log_amount', 'cf_no_of_documents', 'cf_claim_amount', 'cf_console_barcode', 'cf_case_uploaded_by'];
  const step = (job, output, status = 'DONE') => ({ job, status, output, createdAt: new Date('2026-12-03T02:00:00Z') });
  const record = { claimNo: '2610080016', tpaCaseNumber: 'AYA-CL-26043392' };

  it('has a value for every mandatory field before the claim is read', () => {
    const { type, fields } = newTicketFor(record, [step('api-claim-intake', { crtDate: '2026-10-08 10:00:00' })]);
    expect(type).toBe('Claim Submission');
    for (const name of MANDATORY) expect([name, fields[name] ?? '']).not.toEqual([name, '']);
    expect(fields).toMatchObject({ cf_company_name: 'NA', cf_claim_amount: 0, cf_case_uploaded_by: 'STPAI', cf_claim_number: '2610080016', cf_claim_submitted_date: '2026-10-08' });
    expect(Object.values(fields)).not.toContain(null);
  });

  it('uses the real values once they are known, and not those of a failed step', () => {
    const { fields } = newTicketFor(record, [
      step('api-material-download', { documents: [{ barcodeId: 'A9', createdAt: '2026-10-08', expected: 9 }] }),
      step('api-claim-recognition', { recognizedType: 'x', extractedFields }),
      step('api-member-verification', { iasMemberInfoResponse: { payload: { policyholder: { SCMA_OID_POHO_TYPE: 'POHO_TYPE_G' } } } }, 'FAILED'),
    ]);
    expect(fields).toMatchObject({ cf_company_name: 'NA', cf_policy_number: 'P-1', cf_claimant_name: 'Mg Mg', cf_claim_amount: 20000, cf_no_of_documents: 9, cf_console_barcode: 'A9', cf_log_amount: '0' });
  });
});

describe('updateTicket', () => {
  const realFetch = global.fetch;
  afterEach(() => { global.fetch = realFetch; });
  const reply = (body) => ({ ok: true, status: 200, headers: { get: () => '0' }, json: async () => body });
  const statusField = [{ choices: { 2: ['Open', 'Open'], 8: ['JD1-Pending Doc', 'JD1-Pending Doc'] } }];

  function fakeFreshdesk(ticket) {
    global.fetch = jest.fn(async (url, init) => {
      if (url.includes('/ticket_fields')) return reply(statusField);
      if (init.method === 'GET') return reply(ticket);
      return reply({});
    });
  }
  const puts = () => global.fetch.mock.calls.filter(([, init]) => init.method === 'PUT').map(([, init]) => JSON.parse(init.body));

  it('sends only what differs, and never clears a field with an empty value', async () => {
    fakeFreshdesk({ id: 4, status: 2, custom_fields: { cf_claimant_name: 'Mg Mg', cf_policy_number: null } });
    const result = await updateTicket(4, {
      status: 'JD1-Pending Doc', type: 'Claim Submission', fields: { cf_claimant_name: 'Mg Mg', cf_policy_number: 'P-1', cf_claim_number: null },
    });
    expect(result).toBe('updated');
    expect(puts()).toEqual([{ status: 8, type: 'Claim Submission', custom_fields: { cf_policy_number: 'P-1' } }]);
  });

  it('whenEmpty: only for a field that is empty on the ticket and has no value of its own', async () => {
    const whenEmpty = { cf_log_amount: '0', cf_console_barcode: 'NA' };
    fakeFreshdesk({ id: 4, status: 2, custom_fields: { cf_log_amount: null, cf_console_barcode: null } });
    await updateTicket(4, { fields: { cf_console_barcode: null }, whenEmpty });
    expect(puts()).toEqual([{ custom_fields: whenEmpty }]);

    fakeFreshdesk({ id: 4, status: 2, custom_fields: { cf_log_amount: '50000', cf_console_barcode: 'NA' } }); // Ops typed an amount
    await updateTicket(4, { fields: { cf_console_barcode: 'B2' }, whenEmpty });
    expect(puts()).toEqual([{ custom_fields: { cf_console_barcode: 'B2' } }]);
    fakeFreshdesk({ id: 4, status: 2, custom_fields: { cf_log_amount: '0', cf_console_barcode: 'B2' } });
    expect(await updateTicket(4, { fields: { cf_console_barcode: null }, whenEmpty })).toBe('unchanged');
  });

  // UAT ticket 43 (2026-12-31): Freshdesk refused the whole update, because No of Documents had no value before the upload.
  it('an email ticket before the console upload gets every field that Freshdesk asks for on an update', async () => {
    const asked = ['cf_company_name', 'cf_policy_number', 'cf_claimant_name', 'cf_no_of_documents', 'cf_claim_amount', 'cf_member_name', 'cf_log_amount', 'cf_console_barcode'];
    fakeFreshdesk({ id: 43, status: 2, custom_fields: {} });
    await updateTicket(43, ticketUpdateFor(caseAt('DOCUMENTS_REVIEW')));
    const sent = puts()[0].custom_fields;
    expect(asked.filter((name) => sent[name] == null || sent[name] === '')).toEqual([]);
    expect(sent).toMatchObject({ cf_no_of_documents: 0, cf_company_name: 'NA', cf_policy_number: 'P-1' });
    expect(sent).not.toHaveProperty('cf_case_uploaded_by');

    // After the upload, the real count replaces the 0.
    fakeFreshdesk({ id: 43, status: 2, type: 'Claim Submission', custom_fields: sent });
    await updateTicket(43, ticketUpdateFor(caseAt('DOCUMENTS_UPLOADED', { consoleUploadResult: { pageCount: 7 } })));
    expect(puts()[0].custom_fields).toMatchObject({ cf_no_of_documents: 7, cf_case_uploaded_by: 'STPAI' });
  });

  it('sends no PUT when the ticket already shows it', async () => {
    fakeFreshdesk({ id: 4, status: 8, type: 'Claim Submission', custom_fields: { cf_claim_amount: 20000 } });
    expect(await updateTicket(4, { status: 'JD1-Pending Doc', type: 'Claim Submission', fields: { cf_claim_amount: 20000 } })).toBe('unchanged');
    expect(puts()).toEqual([]);
  });

  it('still sends the type and fields, then fails, on a status name the account does not have', async () => {
    fakeFreshdesk({ id: 4, status: 2, custom_fields: {} });
    await expect(updateTicket(4, { status: 'JD3-Approved', type: 'Claim Submission', fields: { cf_claim_number: 'CL-9' } }))
      .rejects.toThrow('no ticket status named "JD3-Approved"');
    expect(puts()).toEqual([{ type: 'Claim Submission', custom_fields: { cf_claim_number: 'CL-9' } }]);
  });
});
