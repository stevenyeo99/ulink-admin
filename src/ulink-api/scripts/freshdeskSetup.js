'use strict';

// Sets up the Freshdesk ticket fields, statuses and ticket types in scripts/freshdeskTicketFields.json, on the
// account in FRESHDESK_DOMAIN / FRESHDESK_API_KEY. Run manually:
//   node scripts/freshdeskSetup.js                              dry run on the .env account: prints the plan only
//   node scripts/freshdeskSetup.js --apply                      makes the changes
//   node --env-file=.env.prod scripts/freshdeskSetup.js         dry run on another account
//
// Safe to run twice. A field that does not exist is created (it must have "label" and "type"). A field that exists
// only gets the choices it is missing; nothing is renamed, changed or deleted. Freshdesk makes the API name from the
// label, so a created field whose name differs from "name" stops the run. "createLabel" gives a field the label that
// makes its production API name (cf_member_name from "Member Name"); the script then sets "label".

const fields = require('./freshdeskTicketFields.json').fields;
const config = require('../config');
const freshdesk = require('../channels/freshdeskClient');

const APPLY = process.argv.includes('--apply');
const BASE = '/admin/ticket_fields';

// A choice in the JSON is a value, or an object with the value and extra Freshdesk settings (stop_sla_timer).
const toChoice = (c) => (typeof c === 'string' ? { value: c } : c);

// Status choices also need the name the customer sees.
function choiceBody(fieldName, choice) {
  return fieldName === 'status' ? { label_for_customers: choice.value, ...choice } : choice;
}

async function main() {
  console.log(`${APPLY ? 'APPLY' : 'DRY RUN'} on ${config.freshdesk.domain}`);
  const existing = new Map((await freshdesk.get(BASE)).map((f) => [f.name, f]));

  for (const field of fields) {
    const choices = (field.choices || []).map(toChoice);
    const current = existing.get(field.name);

    if (!current) {
      if (!field.label || !field.type) throw new Error(`${field.name}: not on the account, and has no label or type to create it`);
      console.log(`create  ${field.name} (${field.type})${choices.length ? ` choices: ${choices.map((c) => c.value).join(', ')}` : ''}`);
      if (!APPLY) continue;
      const createLabel = field.createLabel || field.label;
      const created = await freshdesk.post(BASE, {
        label: createLabel,
        label_for_customers: createLabel,
        type: field.type,
        ...(choices.length && { choices: choices.map((c, i) => ({ ...c, position: i + 1 })) }),
      });
      if (created.name !== field.name) throw new Error(`created ${created.name} (id ${created.id}), expected ${field.name}`);
      if (createLabel !== field.label) await freshdesk.put(`${BASE}/${created.id}`, { label: field.label, label_for_customers: field.label });
      console.log(`        id ${created.id}`);
      continue;
    }

    if (field.type && current.type !== field.type) console.log(`WARN    ${field.name} is ${current.type} on the account, JSON says ${field.type}`);
    if (!choices.length) {
      console.log(`exists  ${field.name}`);
      continue;
    }
    // The list call leaves out choices, so read the field itself.
    const currentChoices = (await freshdesk.get(`${BASE}/${current.id}`)).choices || [];
    const have = new Set(currentChoices.map((c) => c.value));
    // Freshdesk needs a position for each new choice: after the ones the field has.
    const missing = choices.filter((c) => !have.has(c.value)).map((c, i) => ({ ...c, position: currentChoices.length + i + 1 }));
    if (!missing.length) {
      console.log(`exists  ${field.name} (all choices present)`);
      continue;
    }
    console.log(`choices ${field.name} add: ${missing.map((c) => c.value).join(', ')}`);
    if (APPLY) await freshdesk.put(`${BASE}/${current.id}`, { choices: missing.map((c) => choiceBody(field.name, c)) });
  }
  if (!APPLY) console.log('Dry run only. Add --apply to make these changes.');
}

main().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
