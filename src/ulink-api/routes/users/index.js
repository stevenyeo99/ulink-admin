const express = require('express');
const { listUsers, saveUserScope } = require('../../controllers/users/usersController');
const router = express.Router();

/**
 * @openapi
 * /api/users:
 *   get:
 *     tags: [users]
 *     summary: Console users with their case scope, and the number of cases per IAS policy ref number (super admin)
 *     responses:
 *       200:
 *         description: "{ users: [{ id, username, name, role, isActive, caseScope }], policyCounts: { refNo: n } }"
 */
router.get('/', listUsers);

/**
 * @openapi
 * /api/users/{username}/scope:
 *   put:
 *     tags: [users]
 *     summary: Which cases a user sees (super admin)
 *     parameters:
 *       - name: username
 *         in: path
 *         required: true
 *         schema: { type: string }
 *     requestBody:
 *       content:
 *         application/json:
 *           example: { sources: [EMAIL, API], allPolicies: false, policyRefNos: [AYA/YGN/AYH/25000570] }
 *     responses:
 *       200:
 *         description: "{ user }"
 *       400:
 *         description: A wrong scope
 */
router.put('/:username/scope', saveUserScope);

module.exports = router;
