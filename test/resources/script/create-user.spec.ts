import { createHash } from 'node:crypto';
import type { Kysely } from 'kysely';
import { CreateUser } from '../../../resources/script/create-user.js';
import { UserAdapter } from '@/adapter/outbound/repository/user.adapter.js';
import type { Database } from '@/adapter/outbound/kysely/schema.js';
import { startTestDatabase } from '../../__support__/test-database.js';

describe('create-user', () => {
  let db: Kysely<Database>;
  let stop: () => Promise<void>;

  beforeAll(async () => {
    ({ db, stop } = await startTestDatabase());
  }, 90_000);

  afterAll(async () => {
    await stop();
  });

  beforeEach(async () => {
    await db.deleteFrom('users').execute();
  });

  async function run(argv: string[], appEnv: 'staging' | 'production' = 'staging') {
    const out: string[] = [];
    const err: string[] = [];
    const code = await new CreateUser({
      appEnv,
      users: new UserAdapter(db),
      print: (line) => out.push(line),
      printError: (line) => err.push(line),
    }).run(argv);
    return { code, out: out.join('\n'), err: err.join('\n') };
  }

  it('[when]:a display name is given, [then]:a user is stored at ask_before_changes and exit code is 0', async () => {
    const result = await run(['Minsu']);

    expect(result.code).toBe(0);
    const users = await db.selectFrom('users').selectAll().execute();
    expect(users).toHaveLength(1);
    expect(users[0]).toMatchObject({ display_name: 'Minsu', permission_level: 'ask_before_changes', revoked_at: null });
  });

  it('[when]:a user is created, [then]:the key is printed once and only its SHA-256 hash is stored', async () => {
    const result = await run(['Minsu']);

    const keys = result.out.match(/bak_stg_[A-Za-z0-9_-]{43}/g) ?? [];
    expect(keys).toHaveLength(1);
    const user = await db.selectFrom('users').selectAll().executeTakeFirstOrThrow();
    expect(user.access_key_hash).toBe(
      createHash('sha256')
        .update(keys[0] as string)
        .digest('hex'),
    );
    expect(JSON.stringify(user)).not.toContain(keys[0]);
  });

  it('[when]:the environment is production, [then]:the printed key starts with bak_prd_', async () => {
    const result = await run(['Minsu'], 'production');

    expect(result.out).toMatch(/bak_prd_[A-Za-z0-9_-]{43}/);
  });

  it('[when]:two users are created, [then]:their keys differ', async () => {
    const first = await run(['A']);
    const second = await run(['B']);

    expect(first.out.match(/bak_stg_\S+/)?.[0]).not.toBe(second.out.match(/bak_stg_\S+/)?.[0]);
  });

  it.each([[[]], [['']], [['   ']]])(
    '[when]:display name is empty (%j), [then]:exit code is 1 and nothing is stored',
    async (argv) => {
      const result = await run(argv);

      expect(result.code).toBe(1);
      expect(result.err).not.toBe('');
      expect(result.out).not.toContain('bak_');
      expect(await db.selectFrom('users').selectAll().execute()).toHaveLength(0);
    },
  );

  it('[when]:more than one argument is given, [then]:exit code is 1 and nothing is stored', async () => {
    const result = await run(['Min', 'su']);

    expect(result.code).toBe(1);
    expect(await db.selectFrom('users').selectAll().execute()).toHaveLength(0);
  });
});
