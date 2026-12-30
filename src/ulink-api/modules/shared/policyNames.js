const { literal } = require('sequelize');

// The names the case lists show and search by (owner, 2026-12-30): the company, and the claimant (the insured person)
// under it. Company: AYAS for an individual policy, else the claim form's company name, as on the Freshdesk ticket
// (freshdesk-ticket-update cf_company_name). IAS says which (its policy holder type), so before the member is found it
// is the claim form's name. One SQL text for the list and the search: a search finds the name the list shows.
// An email case has both answers on its row, an API case in the latest DONE step of its job (api-pipeline/caseView.js).
const latest = (job, key, path) => `(SELECT s.output#>>'{${key},${path}}' FROM ulink_api_case_steps s WHERE s.case_id = "Case"."id"`
  + ` AND s.job = '${job}' AND s.status = 'DONE' AND s.output IS NOT NULL ORDER BY s.created_at DESC LIMIT 1)`;
const value = (column, job, key, path) => `CASE WHEN "Case"."source" = 'API' THEN ${latest(job, key, path)} ELSE "Case"."${column}"#>>'{${path}}' END`;
const onForm = (path) => value('extracted_fields', 'api-claim-recognition', 'extractedFields', path);
const holderType = value('ias_member_info_response', 'api-member-verification', 'iasMemberInfoResponse', 'payload,policyholder,SCMA_OID_POHO_TYPE');

const COMPANY_SQL = `(CASE WHEN (${holderType}) = 'POHO_TYPE_I' THEN 'AYAS' ELSE ${onForm('policy,company_name')} END)`;

// For a Case query's attributes, and the two values of a row it read.
const POLICY_NAME_ATTRIBUTES = [[literal(COMPANY_SQL), 'company'], [literal(`(${onForm('claimant,claimant_name')})`), 'claimant']];
const policyNames = (row) => ({ company: row.dataValues?.company ?? null, claimant: row.dataValues?.claimant ?? null });

module.exports = { COMPANY_SQL, POLICY_NAME_ATTRIBUTES, policyNames };
