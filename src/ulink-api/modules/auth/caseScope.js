// Which cases a console user sees (owner, 2026-12-30), set on the Users page: the flows (Email / API) and the policies —
// all, or a list of policy ref numbers. No scope saved: every case (the default). It applies to super admins too, for now
// the only role, and any of them can change any scope: it sorts the work, it does not keep cases secret.
// The policy is IAS's, not the one the AI read on the claim form: a misread number never shows a case to the wrong
// user. So a case IAS has not matched is seen only by those who see all policies.
// Read from the database on each request, not from the login token: a change works at once.
const { Op } = require('sequelize');
const { sequelize, User, Case } = require('../../db/models');
const { policyRefIn, policyRefKey } = require('../shared/policyNames');

const SOURCES = ['EMAIL', 'API'];
const MAX_REFS = 500;
const ALL = { sources: SOURCES, allPolicies: true, policyRefNos: [] };

/** The scope from the Users page, cleaned: { scope } or { error }. */
function cleanScope(input) {
  const { sources, allPolicies, policyRefNos } = input || {};
  if (!Array.isArray(sources) || !sources.length || sources.some((s) => !SOURCES.includes(s))) return { error: 'Choose Email, API or both.' };
  if (typeof allPolicies !== 'boolean') return { error: 'Choose the policies.' };
  if (!Array.isArray(policyRefNos) || policyRefNos.some((r) => typeof r !== 'string' || r.length > 100)) return { error: 'Enter one policy ref number per line.' };
  const refs = [...new Set(policyRefNos.map(policyRefKey).filter(Boolean))];
  if (!allPolicies && !refs.length) return { error: 'Enter at least one policy ref number.' };
  if (refs.length > MAX_REFS) return { error: `At most ${MAX_REFS} policy ref numbers.` };
  return { scope: { sources: SOURCES.filter((s) => sources.includes(s)), allPolicies, policyRefNos: refs } };
}

/** The condition on a Case query for this scope; null: no limit. */
function scopeWhere(scope) {
  const { sources, allPolicies, policyRefNos } = scope || ALL;
  const limits = [];
  if (sources.length < SOURCES.length) limits.push({ source: { [Op.in]: sources } });
  if (!allPolicies) limits.push(policyRefIn(policyRefNos.map((r) => sequelize.escape(r))));
  return limits.length ? { [Op.and]: limits } : null;
}

/** Express middleware for /api/cases, after requireAuth: the user's limit on req.caseScopeWhere. */
async function loadCaseScope(req, res, next) {
  try {
    const user = await User.findByPk(req.user.id, { attributes: ['isActive', 'caseScope'] });
    if (!user?.isActive) return res.status(401).json({ error: { message: 'Log in to continue.', status: 401 } });
    req.caseSources = (user.caseScope || ALL).sources;
    req.caseScopeWhere = scopeWhere(user.caseScope);
    return next();
  } catch (error) {
    return next(error);
  }
}

/** A list's where, with the user's limit added. Every query that lists or counts cases for a user goes through it. */
const inScope = (req, where) => (req.caseScopeWhere ? { ...where, [Op.and]: [...(where[Op.and] || []), req.caseScopeWhere] } : where);

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/** router.param for the case id: every address of one case. Outside the scope reads as not found. */
async function caseInScope(req, res, next, id) {
  if (!req.caseScopeWhere) return next();
  try {
    if (UUID.test(id) && await Case.count({ where: inScope(req, { id }) })) return next();
    return res.status(404).json({ error: { message: `Case ${id} not found`, status: 404 } });
  } catch (error) {
    return next(error);
  }
}

module.exports = { cleanScope, scopeWhere, loadCaseScope, inScope, caseInScope };
