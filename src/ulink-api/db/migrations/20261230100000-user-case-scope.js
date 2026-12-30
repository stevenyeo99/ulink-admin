'use strict';

// Which cases each console user sees (owner, 2026-12-30): the flows (Email / API) and the policies (all, or a list of
// policy ref numbers). Null: every case, the default. See modules/auth/caseScope.js.

module.exports = {
  async up(queryInterface, Sequelize) {
    await queryInterface.addColumn('ulink_users', 'case_scope', { type: Sequelize.JSONB, allowNull: true });
  },

  async down(queryInterface) {
    await queryInterface.removeColumn('ulink_users', 'case_scope');
  },
};
