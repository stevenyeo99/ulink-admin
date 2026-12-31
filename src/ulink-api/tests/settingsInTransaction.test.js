// UAT 2026-12-31 (ticket 43): the server has one database connection. The missing-documents email read the settings outside
// the open transaction, waited for a second connection until "Operation timeout", and the whole document check rolled back.
jest.mock('../db/models', () => ({
  Setting: { findAll: jest.fn(async () => []) },
  EmailThread: { findAll: jest.fn(async () => []) },
  EmailMessage: { findOne: jest.fn(async () => null) },
  EmailTask: { findOne: jest.fn(async () => null), create: jest.fn(async () => ({})) },
}));
const models = require('../db/models');
const { queueMissingDocumentsEmail } = require('../modules/document-checking/service');

it('every database call of the missing-documents email uses the open transaction, the settings too', async () => {
  const transaction = { id: 'open' };
  await queueMissingDocumentsEmail(transaction, 'case-1', { issues: ['No Medical Report(s)'], details: [] });

  expect(models.EmailTask.create).toHaveBeenCalled();
  for (const model of Object.values(models)) {
    for (const call of Object.values(model)) {
      for (const args of call.mock.calls) expect(args[args.length - 1]).toMatchObject({ transaction });
    }
  }
});
