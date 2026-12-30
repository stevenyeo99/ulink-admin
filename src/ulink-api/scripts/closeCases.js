#!/usr/bin/env node
// Closes the cases of a list that ULINK finished outside the system (modules/case-close/close.js: the same rules and
// history entry as the Close case button). Nothing goes to IAS or the customer.
//
//   npm run case:close -- <file> --reason "Assessed by hand in IAS"            shows each case, changes nothing
//   npm run case:close -- <file> --reason "Assessed by hand in IAS" --apply    closes the cases that can be closed
//
// <file>: one claim number (IAS or AYA-CL-) per line.

require('dotenv').config({ quiet: true });
const fs = require('fs');
const { Op } = require('sequelize');
const { sequelize, Case } = require('../db/models');
const { closeState, closeCase } = require('../modules/case-close/close');
const { activeClaims } = require('../modules/case-claim/claim');
const { getSettings } = require('../modules/settings/settings');

async function main([file, ...args]) {
  const at = args.indexOf('--reason');
  const comment = at >= 0 ? String(args[at + 1] ?? '').trim() : '';
  if (!file || comment.length < 3 || comment.startsWith('--')) throw new Error('Usage: npm run case:close -- <file> --reason "why" [--apply]');
  const apply = args.includes('--apply');
  const numbers = [...new Set(fs.readFileSync(file, 'utf8').split(/\r?\n/).map((line) => line.trim()).filter(Boolean))];
  const settings = await getSettings();
  const count = {};
  for (const number of numbers) {
    const cases = await Case.findAll({ where: { [Op.or]: [{ claimNo: number }, { tpaCaseNumber: number }, { 'extractedFields.claim.insurer_case_number': number }] } }); // the last: email cases
    const held = cases.length === 1 && (await activeClaims([cases[0].id])).size > 0;
    let result;
    if (cases.length !== 1) result = cases.length ? 'SKIPPED: more than one case' : 'NOT FOUND';
    else if (held) result = 'SKIPPED: a person is reviewing it now';
    else if (!apply) { const state = closeState(cases[0], settings); result = state.allowed ? ['can be closed', state.warning].filter(Boolean).join(' - ') : `SKIPPED: ${state.reason}`; }
    else { const done = await closeCase(cases[0], { operator: 'the close list (command line)', comment }); result = done.error ? `SKIPPED: ${done.error}` : 'closed'; }
    count[result] = (count[result] || 0) + 1;
    console.log([number, cases[0]?.currentStatus ?? '-', result].join('\t'));
  }
  console.log(`\n${numbers.length} numbers: ${Object.entries(count).map(([what, n]) => `${n} ${what}`).join('; ')}`);
  if (!apply) console.log('Nothing was changed. Add --apply to close them.');
}

main(process.argv.slice(2))
  .catch((error) => { console.error(error.message); process.exitCode = 1; })
  .finally(() => sequelize.close());
