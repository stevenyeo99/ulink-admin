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

// The user's case scope (modules/auth/caseScope.js) reads IAS's policy ref numbers, not the claim form's. Any policy period
// that IAS returned counts: a member has one per year, and which one covers the claim is the member check's business.
// API: the last answer that had a policy, so a case does not leave its reviewer when their correction finds no member.
const policyRefKey = (ref) => ref.replace(/\s+/g, '').toUpperCase();
const POLICIES_SQL = `CASE WHEN "Case"."source" = 'API' THEN (SELECT s.output#>'{iasMemberInfoResponse,payload,policies}' FROM ulink_api_case_steps s`
  + ` WHERE s.case_id = "Case"."id" AND s.job = 'api-member-verification' AND s.status = 'DONE'`
  + ` AND s.output#>'{iasMemberInfoResponse,payload,policies,0}' IS NOT NULL ORDER BY s.created_at DESC LIMIT 1)`
  + ` ELSE "Case"."ias_member_info_response"#>'{payload,policies}' END`;
const REFS_SQL = `jsonb_path_query(${POLICIES_SQL}, '$[*].POCY_REF_NO') r`;
const REF_KEY_SQL = `UPPER(REGEXP_REPLACE(r#>>'{}', '\\s+', '', 'g'))`;
// quoted: the numbers (policyRefKey), already escaped as SQL texts.
const policyRefIn = (quoted) => literal(`EXISTS (SELECT 1 FROM ${REFS_SQL} WHERE ${REF_KEY_SQL} IN (${quoted.join(', ')}))`);
// Cases per number.
const POLICY_COUNTS_QUERY = `SELECT ${REF_KEY_SQL} AS ref, COUNT(DISTINCT "Case"."id") AS count FROM ulink_cases AS "Case" CROSS JOIN LATERAL ${REFS_SQL} GROUP BY 1`;

const COMPANY_SQL = `(CASE WHEN (${holderType}) = 'POHO_TYPE_I' THEN 'AYAS' ELSE ${onForm('policy,company_name')} END)`;

// One company for the filter: the names on claim forms differ in capitals and spaces, not more is joined.
// ponytail: worked out from the JSON of every case on each request; a stored column when there are many thousands.
const keyOf = (sql) => `UPPER(TRIM(REGEXP_REPLACE(${sql}, '\\s+', ' ', 'g')))`;
const COMPANY_KEY_SQL = keyOf(COMPANY_SQL);
// quoted: the company chosen, already escaped as an SQL text.
const companyIs = (quoted) => literal(`${COMPANY_KEY_SQL} = ${keyOf(quoted)}`);

// For a Case query's attributes, and the two values of a row it read.
const POLICY_NAME_ATTRIBUTES = [[literal(COMPANY_SQL), 'company'], [literal(`(${onForm('claimant,claimant_name')})`), 'claimant']];
const policyNames = (row) => ({ company: row.dataValues?.company ?? null, claimant: row.dataValues?.claimant ?? null });

module.exports = { POLICY_COUNTS_QUERY, policyRefIn, policyRefKey, COMPANY_SQL, COMPANY_KEY_SQL, companyIs, POLICY_NAME_ATTRIBUTES, policyNames };
