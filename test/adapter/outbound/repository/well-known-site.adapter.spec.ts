import { sql, type Kysely, type Selectable } from 'kysely';
import { Migrate } from '../../../../resources/script/migrate.js';
import type { Database } from '@/adapter/outbound/kysely/schema.js';
import { WellKnownSiteAdapter } from '@/adapter/outbound/repository/well-known-site.adapter.js';
import { startTestDatabase } from '../../../__support__/test-database.js';

describe('WellKnownSiteAdapter', () => {
  let db: Kysely<Database>;
  let stop: () => Promise<void>;
  let adapter: WellKnownSiteAdapter;
  let seeded: Selectable<Database['well_known_sites']>[];

  beforeAll(async () => {
    ({ db, stop } = await startTestDatabase());
    adapter = new WellKnownSiteAdapter(db);
    seeded = await db.selectFrom('well_known_sites').selectAll().execute();
  }, 90_000);

  beforeEach(async () => {
    await db.deleteFrom('well_known_sites').execute();
    await db.insertInto('well_known_sites').values(seeded).execute();
  });

  afterAll(async () => {
    await stop();
  });

  it('[when]:the database is freshly migrated, [then]:findAll returns the 77 seeded sites', async () => {
    const sites = await adapter.findAll();

    expect(sites).toHaveLength(77);
    expect(sites.find((site) => site.name === '쿠팡')).toEqual({
      name: '쿠팡',
      aliases: ['coupang', '쿠팡 와우'],
      category: 'shopping',
      homeUrl: 'https://www.coupang.com/',
      loginUrl: 'https://login.coupang.com/login/login.pang',
      notes: '쿠팡 구매자 사이트이며, 봇 차단이 강해 접속이 막힐 수 있고 판매자는 쿠팡 Wing입니다.',
    });
  });

  it('[when]:a site has no login address, [then]:loginUrl comes back null', async () => {
    const sites = await adapter.findAll();

    expect(sites.find((site) => site.name === '토스뱅크')?.loginUrl).toBeNull();
  });

  it('[when]:a row is added by hand with defaults, [then]:the next findAll holds it with empty aliases and notes', async () => {
    await sql`INSERT INTO well_known_sites (name, category, home_url) VALUES ('손님 가게', 'other', 'https://guest.example/')`.execute(
      db,
    );

    const sites = await adapter.findAll();

    expect(sites.find((site) => site.name === '손님 가게')).toEqual({
      name: '손님 가게',
      aliases: [],
      category: 'other',
      homeUrl: 'https://guest.example/',
      loginUrl: null,
      notes: '',
    });
  });

  it('[when]:a row is written again with ON CONFLICT (name) DO UPDATE, [then]:it is changed and not duplicated', async () => {
    await sql`
      INSERT INTO well_known_sites (name, category, home_url, login_url) VALUES ('쿠팡', 'shopping', 'https://www.coupang.com/', 'https://login.coupang.com/new')
      ON CONFLICT (name) DO UPDATE SET login_url = EXCLUDED.login_url`.execute(db);

    const sites = (await adapter.findAll()).filter((site) => site.name === '쿠팡');

    expect(sites.map((site) => site.loginUrl)).toEqual(['https://login.coupang.com/new']);
  });

  it.each([
    ['home_url', 'ftp://bad.example/', 'ftp://bad.example/', null, /well_known_sites_home_url_is_web_address/],
    ['home_url', 'javascript:alert(1)', 'javascript:alert(1)', null, /well_known_sites_home_url_is_web_address/],
    ['home_url', 'https://bad .example/', 'https://bad .example/', null, /well_known_sites_home_url_is_web_address/],
    [
      'login_url',
      'ftp://bad.example/',
      'https://ok.example/',
      'ftp://bad.example/',
      /well_known_sites_login_url_is_web_address/,
    ],
  ])(
    '[when]:a row has %s %s, [then]:the constraint refuses it by name',
    async (_column, _value, home, login, message) => {
      await expect(
        sql`INSERT INTO well_known_sites (name, category, home_url, login_url) VALUES (${crypto.randomUUID()}, 'other', ${home}, ${login})`.execute(
          db,
        ),
      ).rejects.toThrow(message);
    },
  );

  it('[when]:a row has a blank name, [then]:the constraint refuses it', async () => {
    await expect(
      sql`INSERT INTO well_known_sites (name, category, home_url) VALUES ('  ', 'other', 'https://ok.example/')`.execute(
        db,
      ),
    ).rejects.toThrow(/well_known_sites_name_not_blank/);
  });

  it('[when]:migrations run again after an edit, [then]:nothing is applied and the edit stays', async () => {
    await sql`UPDATE well_known_sites SET notes = '내 설명' WHERE name = '쿠팡'`.execute(db);

    const applied = await new Migrate(db).toLatest();

    expect(applied).toEqual([]);
    const sites = await adapter.findAll();
    expect(sites.find((site) => site.name === '쿠팡')?.notes).toBe('내 설명');
    expect(sites.filter((site) => site.name === '쿠팡')).toHaveLength(1);
  });
});
