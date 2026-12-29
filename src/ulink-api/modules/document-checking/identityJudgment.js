const fs = require('fs');
const path = require('path');
const config = require('../../config');
const { synthesizeJson } = require('../claim-recognition/llmClient');
const { comparePersonNames } = require('../shared/personName');
const { promptOf } = require('../llm-calls/log');

const ENTITY_MATCH_PROMPT = fs.readFileSync(path.join(__dirname, 'prompts', 'entity-match.md'), 'utf8');
const MEANING_MATCH_PROMPT = fs.readFileSync(path.join(__dirname, 'prompts', 'meaning-match.md'), 'utf8');

// Shared by both judges below — same output shape (a boolean judgment + confidence +
// reason) whether the question is "same entity?" or "does B support A?", so one schema
// and one confidence-gating rule covers both; no reason to duplicate either.
const SCHEMA = {
  type: 'object',
  required: ['consistent', 'confidence', 'reason'],
  properties: {
    consistent: { type: 'boolean' },
    confidence: { type: 'number' },
    reason: { type: 'string' },
  },
};

// Below this, treat the judgment as "can't tell" rather than a confident answer either way
// — same reasoning as every other confidence-gated judge in this codebase
// (policy-exclusion/judge.js, ias-claim-preparation's pickers).
const CONFIDENCE_THRESHOLD = 0.5;

async function judge(systemPrompt, userText) {
  const result = await synthesizeJson({
    systemPrompt,
    userText,
    jsonSchema: SCHEMA,
    reasoningEffort: config.llm.documentCheckingReasoningEffort,
  });
  if (result.confidence < CONFIDENCE_THRESHOLD) return null;
  return { consistent: result.consistent, confidence: result.confidence, reason: result.reason };
}

/**
 * The one reusable "same person/place?" judge — replaces Task 3's bundled
 * identity_consistency judgments (removed from claim-recognition's extraction call), now
 * isolated so a bad case in one comparison can't affect any other. Called once per
 * comparison (bank-account-holder, delegation-payee, patient name, provider name, hospital
 * name) — see document-checking/service.js for the call sites, run in parallel via
 * Promise.all since they're independent of each other.
 *
 * Returns null (never a guess) when either input is null (nothing to compare — same
 * null-means-can't-determine convention as everywhere else) or confidence is too low.
 */
async function entityMatch(a, b) {
  if (a == null || b == null) return null;
  return judge(ENTITY_MATCH_PROMPT, [`Value A: ${a}`, `Value B: ${b}`].join('\n'));
}

/**
 * entityMatch for two names of a person (owner 2026-12-23): the shared title and spacing rule first — the same answer
 * every time, no AI call — and the AI only for what the rule does not decide. A male and a female title on the same name
 * fails the check, so a person decides. Not for hospital names.
 */
async function personMatch(a, b, match = entityMatch) {
  const verdict = comparePersonNames(a, b);
  if (verdict === 'same') return { consistent: true, confidence: 1, reason: `Same name: "${a}" and "${b}" (titles, capitals and spaces do not count).` };
  if (verdict === 'title_conflict') {
    return { consistent: false, confidence: 1, reason: `"${a}" and "${b}" are the same name with a male and a female title, so they can be two people. A person must check.` };
  }
  return match(a, b);
}

/**
 * Item 18 (SOP §8, "Medical Record must support claim") — a genuinely different question
 * from entityMatch: not "do these name the same thing", but "does the medical record's
 * stated diagnosis/treatment reasonably support the claim form's". Deliberately its own
 * prompt (meaning-match.md), not entity-match.md reused with different wording — same
 * "narrow, single-purpose call" principle as everything else built this session. Shares
 * this module's schema/confidence-gating since the output shape is identical.
 */
async function meaningMatch(claimText, recordText) {
  if (claimText == null || recordText == null) return null;
  return judge(MEANING_MATCH_PROMPT, [`Claim form states: ${claimText}`, `Medical record states: ${recordText}`].join('\n'));
}

/**
 * entityMatch with the last check's answers: the same two names under the same prompt and model are not asked again.
 * saved: the comparisons kept on the last result. → { match, comparisons }: match(a, b), and the answers used this time
 * (to keep on the new result). An answer too unsure to use is not kept.
 */
function rememberedMatch(saved = [], ask = entityMatch) {
  const version = `${promptOf(ENTITY_MATCH_PROMPT).promptVersion}|${config.llm.assistantModel}`;
  const comparisons = [];
  const match = async (a, b) => {
    const known = saved.find((c) => c.a === a && c.b === b && c.version === version);
    const judgment = known ? known.judgment : await ask(a, b);
    if (judgment && !comparisons.some((c) => c.a === a && c.b === b)) comparisons.push({ a, b, version, judgment });
    return judgment;
  };
  return { match, comparisons };
}

module.exports = { rememberedMatch, entityMatch, personMatch, meaningMatch };
