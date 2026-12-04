// modules/freshdesk-ticket-update + channels/freshdeskChannel.js updateTicket: the ticket follows the email case.
jest.mock('../config', () => ({ channel: { driver: 'freshdesk' }, freshdesk: { domain: 'x.freshdesk.com', apiKey: 'k' } }));
jest.mock('../db/models', () => ({ EmailMessage: {}, Case: {}, EmailThread: {} }));
const { ticketUpdateFor } = require('../modules/freshdesk-ticket-update/service');
const { updateTicket } = require('../channels/freshdeskChannel');

const extractedFields = {
  claim: { insurer_case_number: 'AYA-CL-26034880', accident_date: null, appointment_date: '2026-11-20' },
  policy: { issue_no: 'CL/YGN/AYH/26027127', policy_no: 'P-1' },
  claimant: { claimant_name: 'Mg Mg' },
};
const caseAt = (currentStatus) => ({
  currentStatus,
  extractedFields,
  claimNo: 'CL-9',
  iasClaimPayload: { Items: [{ PresentedAmt: 15000.4 }, { PresentedAmt: '5000' }] },
});

it('maps each case status to its ticket status', () => {
  expect(ticketUpdateFor(caseAt('RECOGNIZED')).status).toBeNull();
  expect(ticketUpdateFor(caseAt('MEMBER_REVIEW_REQUIRED')).status).toBe('Member Verify');
  expect(ticketUpdateFor(caseAt('READY_FOR_DOCUMENT_CHECKING')).status).toBe('Member Verify');
  expect(ticketUpdateFor(caseAt('INCOMPLETE')).status).toBe('Document Incomplete');
  expect(ticketUpdateFor(caseAt('MEMBER_VERIFIED')).status).toBe('Member Verify');
  expect(ticketUpdateFor(caseAt('CLAIM_CREATED')).status).toBe('Claim Submit');
  expect(ticketUpdateFor(caseAt('CSR_SENT')).status).toBe('Claim Submit');
});

it('fills the form fields after the document check, and Claim No and amount after the IAS submit', () => {
  expect(ticketUpdateFor(caseAt('READY_FOR_DOCUMENT_CHECKING')).fields).toEqual({});
  expect(ticketUpdateFor(caseAt('INCOMPLETE')).fields).toEqual({
    cf_ayasompo_case_number: 'AYA-CL-26034880',
    cf_ayasompo_claim_number: 'CL/YGN/AYH/26027127',
    cf_claimant_name: 'Mg Mg',
    cf_policy_number: 'P-1',
    cf_incurred_date: '2026-11-20',
  });
  expect(ticketUpdateFor(caseAt('CLAIM_CREATED')).fields).toMatchObject({ cf_claim_no: 'CL-9', cf_claim_amount: 20000 });
});

describe('updateTicket', () => {
  const realFetch = global.fetch;
  afterEach(() => { global.fetch = realFetch; });
  const reply = (body) => ({ ok: true, status: 200, headers: { get: () => '0' }, json: async () => body });
  const statusField = [{ choices: { 2: ['Open', 'Open'], 8: ['Member Verify', 'Being Processed'] } }];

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
    const result = await updateTicket(4, { status: 'Member Verify', fields: { cf_claimant_name: 'Mg Mg', cf_policy_number: 'P-1', cf_claim_no: null } });
    expect(result).toBe('updated');
    expect(puts()).toEqual([{ status: 8, custom_fields: { cf_policy_number: 'P-1' } }]);
  });

  it('sends no PUT when the ticket already shows it', async () => {
    fakeFreshdesk({ id: 4, status: 8, custom_fields: { cf_claim_amount: 20000 } });
    expect(await updateTicket(4, { status: 'Member Verify', fields: { cf_claim_amount: 20000 } })).toBe('unchanged');
    expect(puts()).toEqual([]);
  });

  it('fails on a status name the account does not have', async () => {
    fakeFreshdesk({ id: 4, status: 2, custom_fields: {} });
    await expect(updateTicket(4, { status: 'Claim Submit' })).rejects.toThrow('no ticket status named "Claim Submit"');
  });
});
