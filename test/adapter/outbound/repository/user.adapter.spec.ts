import type { Kysely } from 'kysely';
import type { Database } from '@/adapter/outbound/kysely/schema.js';
import { UserAdapter } from '@/adapter/outbound/repository/user.adapter.js';
import { startTestDatabase } from '../../../__support__/test-database.js';

describe('UserAdapter', () => {
  let db: Kysely<Database>;
  let stop: () => Promise<void>;
  let adapter: UserAdapter;

  beforeAll(async () => {
    ({ db, stop } = await startTestDatabase());
    adapter = new UserAdapter(db);
  }, 90_000);

  afterAll(async () => {
    await stop();
  });

  it('[when]:users exist, [then]:findAllIds lists every one of them', async () => {
    const first = await adapter.insertDisplayNameAndAccessKeyHash('a', crypto.randomUUID());
    const second = await adapter.insertDisplayNameAndAccessKeyHash('b', crypto.randomUUID());

    expect(await adapter.findAllIds()).toEqual(expect.arrayContaining([first.id, second.id]));
  });
});
