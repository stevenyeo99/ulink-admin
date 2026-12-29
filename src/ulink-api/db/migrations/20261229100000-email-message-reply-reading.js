'use strict';

// What the AI read in a customer's reply (Freshdesk feedback 28/12, Phase 5): for each item the customer was asked for,
// whether the text answers it. A suggestion for the reviewer only. Null: not read (no text, nothing asked, or the AI
// failed). See modules/reply-reading/service.js.

module.exports = {
  async up(queryInterface, Sequelize) {
    await queryInterface.addColumn('ulink_email_messages', 'reply_reading', { type: Sequelize.JSONB, allowNull: true });
  },

  async down(queryInterface) {
    await queryInterface.removeColumn('ulink_email_messages', 'reply_reading');
  },
};
