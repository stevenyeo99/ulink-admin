// Which cases a console user sees (modules/auth/caseScope.js): the scope from the Users page limits every list, every
// count and every address of one case. Models are mocked: this checks the query each request builds.
process.env.JWT_SECRET = 'test-secret-for-jwt';

jest.mock('../db/models', () => {
  const actual = jest.requireActual('../db/models');
  const none = () => ({ findAll: jest.fn(async () => []), findByPk: jest.fn(async () => null) });
  return {
    ...actual,
    User: { findByPk: jest.fn(), findOne: jest.fn(), findAll: jest.fn(async () => []) },
    Case: { findAll: jest.fn(async () => []), count: jest.fn(async () => 0), findAndCountAll: jest.fn(async () => ({ rows: [], count: 0 })), findByPk: jest.fn(async () => null) },
    Setting: none(), CaseClaim: none(), CaseEvent: none(), ApiCaseStep: none(), LlmCall: none(), JobLock: none(),
    PipelineRun: { findOne: jest.fn(async () => null) },
  };
});

const request = require('supertest');
const { Op } = require('sequelize');
const { User, Case, LlmCall } = require('../db/models');
const { signToken } = require('../modules/auth/auth');
const { cleanScope } = require('../modules/auth/caseScope');
const casesRouter = require('../routes/cases');
const app = require('../app');

const auth = `Bearer ${signToken({ id: 'u1', username: 'aye', name: 'Aye', role: 'super_admin' })}`;
const get = (path) => request(app).get(path).set('Authorization', auth);
const CASE = '11111111-1111-4111-8111-111111111111';
const LIMITED = { sources: ['API'], allPolicies: false, policyRefNos: ["AYA/YGN/O'X/1"] };
const seesOnly = (caseScope, isActive = true) => User.findByPk.mockResolvedValue({ isActive, caseScope });
const wheres = () => [Case.findAll, Case.count, Case.findAndCountAll].flatMap((f) => f.mock.calls.map(([query]) => query.where));
const limitOf = (where) => (where[Op.and] || []).find((c) => c[Op.and])?.[Op.and];

beforeEach(() => jest.clearAllMocks());

it('limits every list and count, also with a search and a company', async () => {
  seesOnly(LIMITED);
  for (const path of ['', '/overview', '/companies', '/review-queue', '/reviewed', '/next', '/approvals']) {
    jest.clearAllMocks();
    expect({ path, status: (await get(`/api/cases${path}?q=Aung&company=AYAS`)).status }).toEqual({ path, status: 200 });
    expect(wheres().length).toBeGreaterThan(0);
    for (const where of wheres()) {
      if (path === '/reviewed' && where.source === 'API' && !where[Op.and]) continue; // the lane's health: a number for all
      const [flow, policy] = limitOf(where) || [];
      expect({ path, flow }).toEqual({ path, flow: { source: { [Op.in]: ['API'] } } });
      expect(policy.val).toContain("IN ('AYA/YGN/O''X/1')");
      expect(policy.val).toContain('POCY_REF_NO');
    }
  }
});

it('a user without a scope, or with all of both, sees every case', async () => {
  for (const scope of [null, { sources: ['EMAIL', 'API'], allPolicies: true, policyRefNos: ['X'] }]) {
    seesOnly(scope);
    jest.clearAllMocks();
    await get('/api/cases/approvals');
    expect(wheres()[0][Op.and]).toBeUndefined();
  }
});

it('every address of one case answers "not found" outside the scope, before anything is read or done', async () => {
  seesOnly(LIMITED);
  const routes = casesRouter.stack.filter((l) => l.route && /:(id|caseId)/.test(l.route.path));
  expect(routes.length).toBeGreaterThan(20);
  for (const { route } of routes) {
    const path = route.path.replace(/:(id|caseId)/, CASE).replace(/:\w+/g, 'x');
    for (const method of Object.keys(route.methods)) {
      const res = await request(app)[method](`/api/cases${path}`).set('Authorization', auth).send({});
      expect({ path, status: res.status }).toEqual({ path, status: 404 });
      expect(res.body.error.message).toBe(`Case ${CASE} not found`);
    }
  }
  expect(Case.findByPk).not.toHaveBeenCalled();

  Case.count.mockResolvedValueOnce(1); // in the scope
  expect((await get(`/api/cases/${CASE}/llm-calls`)).status).toBe(200);
  expect(LlmCall.findAll).toHaveBeenCalled();
});

it('a database failure is an error answer, not a stopped API', async () => {
  User.findByPk.mockRejectedValueOnce(new Error('database gone'));
  expect((await get('/api/cases/statuses')).status).toBe(500);
  seesOnly(LIMITED);
  Case.count.mockRejectedValueOnce(new Error('database gone'));
  expect((await get(`/api/cases/${CASE}`)).status).toBe(500);
});

it('a disabled user is out at once; the console gets the flows the user sees', async () => {
  seesOnly(null, false);
  expect((await get('/api/cases')).status).toBe(401);
  seesOnly(LIMITED);
  expect((await get('/api/cases/my-sources')).body).toEqual({ sources: ['API'] });
});

it('saves a cleaned scope and refuses an empty one', async () => {
  expect(cleanScope({ sources: ['API', 'EMAIL'], allPolicies: false, policyRefNos: [' aya/ygn /1 ', 'AYA/YGN/1', ''] }).scope)
    .toEqual({ sources: ['EMAIL', 'API'], allPolicies: false, policyRefNos: ['AYA/YGN/1'] });
  for (const wrong of [undefined, { ...LIMITED, sources: [] }, { ...LIMITED, sources: ['FAX'] }, { ...LIMITED, policyRefNos: [' '] }, { ...LIMITED, policyRefNos: [1] }]) {
    expect(cleanScope(wrong).error).toEqual(expect.any(String));
  }

  const update = jest.fn();
  User.findOne.mockResolvedValue({ id: 'u2', username: 'mya', update });
  const res = await request(app).put('/api/users/mya/scope').set('Authorization', auth).send(LIMITED);
  expect(res.status).toBe(200);
  expect(update).toHaveBeenCalledWith({ caseScope: LIMITED });
});
