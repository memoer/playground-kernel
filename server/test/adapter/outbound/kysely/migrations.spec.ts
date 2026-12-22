import { Kysely, sql } from 'kysely';
import { Migrate } from '../../../../resources/script/migrate.js';
import type { Database } from '@/adapter/outbound/kysely/schema.js';
import { startTestDatabase } from '../../../__support__/test-database.js';

describe('database migrations', () => {
  let db: Kysely<Database>;
  let stop: () => Promise<void>;

  beforeAll(async () => {
    ({ db, stop } = await startTestDatabase());
  }, 90_000);

  afterAll(async () => {
    await stop();
  });

  async function seedUser(): Promise<string> {
    const user = await db
      .insertInto('users')
      .values({ display_name: 'u', access_key_hash: crypto.randomUUID(), revoked_at: null })
      .returning('id')
      .executeTakeFirstOrThrow();
    return user.id;
  }

  async function seedConversation(userId: string): Promise<string> {
    const conversation = await db
      .insertInto('conversations')
      .values({ user_id: userId, ended_at: null })
      .returning('id')
      .executeTakeFirstOrThrow();
    return conversation.id;
  }

  function runValues(userId: string, conversationId: string, status: string) {
    return {
      conversation_id: conversationId,
      user_id: userId,
      client_message_id: crypto.randomUUID(),
      user_text: 'hi',
      answer: null,
      status: status as 'running',
      result: null,
      failure_code: null,
      site_host: null,
      kernel_task_id: null,
      reported_at: null,
      ended_at: null,
    };
  }

  it('[when]:an empty database is migrated, [then]:every table of the contract exists', async () => {
    const rows = await sql<{ table_name: string }>`
      SELECT table_name FROM information_schema.tables WHERE table_schema = 'public'`.execute(db);

    const names = rows.rows.map((row) => row.table_name);
    expect(names).toEqual(
      expect.arrayContaining([
        'users',
        'conversations',
        'runs',
        'run_observations',
        'conversation_events',
        'questions',
        'confirmed_sites',
        'saved_logins',
      ]),
    );
  });

  it('[when]:an empty database is migrated, [then]:each SQL file is recorded under its file name', async () => {
    const rows = await sql<{ name: string }>`SELECT name FROM kysely_migration ORDER BY name`.execute(db);

    expect(rows.rows.map((row) => row.name)).toEqual([
      '0001-create-tables',
      '0002-well-known-sites',
      '0003-agent-texts',
      '0004-small-talk-texts',
      '0005-ask-before-changes-text',
      '0006-point-click-texts',
    ]);
  });

  it('[when]:migrations run a second time, [then]:nothing is applied', async () => {
    const applied = await new Migrate(db).toLatest();

    expect(applied).toEqual([]);
  });

  it('[when]:a user starts a second active run, [then]:the index refuses it', async () => {
    const userId = await seedUser();
    const conversationId = await seedConversation(userId);
    await db
      .insertInto('runs')
      .values(runValues(userId, conversationId, 'running'))
      .execute();

    const second = runValues(userId, conversationId, 'waiting_for_user');

    await expect(db.insertInto('runs').values(second).execute()).rejects.toThrow(/duplicate key/);
  });

  it('[when]:a user has a finished run, [then]:a new active run is allowed', async () => {
    const userId = await seedUser();
    const conversationId = await seedConversation(userId);
    await db
      .insertInto('runs')
      .values(runValues(userId, conversationId, 'completed'))
      .execute();

    const next = runValues(userId, conversationId, 'running');

    await expect(db.insertInto('runs').values(next).execute()).resolves.toBeDefined();
  });

  it('[when]:a run gets a second pending question, [then]:the index refuses it', async () => {
    const userId = await seedUser();
    const conversationId = await seedConversation(userId);
    const run = await db
      .insertInto('runs')
      .values(runValues(userId, conversationId, 'running'))
      .returning('id')
      .executeTakeFirstOrThrow();
    const question = {
      run_id: run.id,
      kind: 'k',
      payload: '{}',
      answer: null,
      expires_at: new Date(),
      closed_at: null,
    };
    await db.insertInto('questions').values(question).execute();

    await expect(db.insertInto('questions').values(question).execute()).rejects.toThrow(/duplicate key/);
  });

  it('[when]:a run is written with an unknown status, [then]:the check refuses it', async () => {
    const userId = await seedUser();
    const conversationId = await seedConversation(userId);

    const bogus = runValues(userId, conversationId, 'bogus');

    await expect(db.insertInto('runs').values(bogus).execute()).rejects.toThrow(/check constraint/);
  });

  it('[when]:20 events are written at once, [then]:seq runs 1 to 20 without a gap', async () => {
    const userId = await seedUser();
    const conversationId = await seedConversation(userId);

    await Promise.all(
      Array.from({ length: 20 }, () =>
        sql`
          WITH next AS (
            UPDATE conversations SET last_event_seq = last_event_seq + 1
            WHERE id = ${conversationId} RETURNING id, last_event_seq
          )
          INSERT INTO conversation_events (conversation_id, seq, type, payload)
          SELECT id, last_event_seq, 't', '{}'::jsonb FROM next`.execute(db),
      ),
    );

    const events = await db
      .selectFrom('conversation_events')
      .select('seq')
      .where('conversation_id', '=', conversationId)
      .orderBy('seq')
      .execute();
    expect(events.map((event) => event.seq)).toEqual(Array.from({ length: 20 }, (_, i) => i + 1));
  });
});
