const { sequelize, User } = require('../../db/models');
const { cleanScope } = require('../../modules/auth/caseScope');
const { POLICY_COUNTS_QUERY } = require('../../modules/shared/policyNames');
const logger = require('../../utils/logger');

// The Users page (super admin): which cases each user sees (modules/auth/caseScope.js). Accounts themselves come from
// the command line (scripts/users.js).
const view = (u) => ({ id: u.id, username: u.username, name: u.name, role: u.role, isActive: u.isActive, caseScope: u.caseScope });

/** GET /api/users — the users, and how many cases each IAS policy ref number has (the page shows it beside a typed one). */
async function listUsers(req, res) {
  const [users, policies] = await Promise.all([
    User.findAll({ order: [['username', 'ASC']] }),
    sequelize.query(POLICY_COUNTS_QUERY, { type: 'SELECT' }),
  ]);
  res.json({ users: users.map(view), policyCounts: Object.fromEntries(policies.filter((p) => p.ref).map((p) => [p.ref, Number(p.count)])) });
}

/** PUT /api/users/:username/scope — { sources, allPolicies, policyRefNos }. Works from the user's next request. */
async function saveUserScope(req, res) {
  const { scope, error } = cleanScope(req.body);
  if (error) return res.status(400).json({ error: { message: error, status: 400 } });
  const user = await User.findOne({ where: { username: String(req.params.username) } });
  if (!user) return res.status(404).json({ error: { message: 'User not found', status: 404 } });
  await user.update({ caseScope: scope });
  logger.info('User case scope changed', { username: user.username, by: req.user.username, scope });
  return res.json({ user: view(user) });
}

module.exports = { listUsers, saveUserScope };
