'use strict';

// Every request to the customer for documents waits for a person, who sends it from the case page (owner, 2026-12-14,
// docs/imp/CR/SYSTEM_6/freshdesk/FRESHDESK_NOTES_PLAN.md Phase 2). The two switches that chose otherwise are gone:
// - holdUnsureMissingDocsEmail: held only when the AI was unsure.
// - apiSendMissingDocumentsEmail: off, API cases never emailed the customer (ULINK did).
// A saved row would only sit unread, so it is deleted. down puts back each switch's old default.

const KEYS = ['holdUnsureMissingDocsEmail', 'apiSendMissingDocumentsEmail'];

module.exports = {
  async up(queryInterface) {
    await queryInterface.bulkDelete('ulink_settings', { key: KEYS });
  },
  async down(queryInterface) {
    const now = new Date();
    await queryInterface.bulkInsert('ulink_settings', [
      { key: 'holdUnsureMissingDocsEmail', value: JSON.stringify(false), created_at: now, updated_at: now },
      { key: 'apiSendMissingDocumentsEmail', value: JSON.stringify(true), created_at: now, updated_at: now },
    ]);
  },
};
