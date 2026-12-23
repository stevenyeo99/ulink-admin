// The one rule for "are these two names the same person's, apart from the title and the spacing?" (owner 2026-12-23,
// STP-PROD_Fix item 11), for both flows: the document check asks it before the AI (identityJudgment.js personMatch) and
// the member check for the account holder in IAS (checks.js). Pure.
//
// Only a sure answer: 'same', 'title_conflict' (the same name with a male and a female title: maybe husband and wife, a
// person decides), or null — not decided here. Never "different": a spelling or script variant is not this rule's job.

const M = 'male';
const F = 'female';
// Written as a word of its own ("U Thiha", "Mg. Aung"). A new title: one line here, and prompts/entity-match.md.
const TITLES = new Map([
  ['u', M], ['ko', M], ['mg', M], ['maung', M], ['mr', M],
  ['daw', F], ['ma', F], ['mrs', F], ['ms', F], ['sayama', F],
  ['saya', null], ['dr', null],
]);
// Burmese script has no space after the title.
const BURMESE_TITLES = [['ဦး', M], ['ကို', M], ['မောင်', M], ['ဒေါ်', F], ['မ', F]];
// The title must end where a syllable ends: a new consonant follows, and it does not close the syllable. So the first
// letter of မြတ်, မင်း or မောင် is never read as the title မ.
const NEXT_SYLLABLE = /^[\u1000-\u102a\u103f](?!\u1037?[\u1039\u103a])/;

// Capitals, spaces and dots do not count.
const words = (name) => String(name).normalize('NFC').toLowerCase().split(/[\s.\u200b-\u200d\ufeff]+/).filter(Boolean);

// { full, bare, gender }: the whole name, the name without ONE leading title (null: no title), and the title's gender.
// "Ko Ko" and "Ma Ma" are names: nothing but another title would be left.
function parse(name) {
  const parts = words(name);
  const full = parts.join('');
  const rest = parts.slice(1).join('');
  if (rest && TITLES.has(parts[0]) && !TITLES.has(rest)) return { full, bare: rest, gender: TITLES.get(parts[0]) };
  for (const [title, gender] of BURMESE_TITLES) {
    const after = full.startsWith(title) ? full.slice(title.length) : '';
    if (NEXT_SYLLABLE.test(after) && !BURMESE_TITLES.some(([t]) => t === after)) return { full, bare: after, gender };
  }
  return { full, bare: null, gender: null };
}

/** 'same' | 'title_conflict' | null (not decided: another name, a spelling or script variant, or nothing to compare). */
function comparePersonNames(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return null;
  const x = parse(a);
  const y = parse(b);
  if ((x.full.match(/\p{L}/gu) || []).length < 2) return null; // "-" is no name
  if (x.full === y.full) return 'same';
  const opposite = Boolean(x.gender && y.gender && x.gender !== y.gender);
  if (x.bare && x.bare === y.bare) return opposite ? 'title_conflict' : 'same';
  // One side's first word can be part of the name ("Ko Ko Aung" and "Ko Aung").
  if (x.bare === y.full || y.bare === x.full) return opposite ? null : 'same';
  return null;
}

module.exports = { comparePersonNames };
