import type { Kysely } from 'kysely';
import { ConfirmedSiteAdapter } from '@/adapter/outbound/repository/confirmed-site.adapter.js';
import type { Database } from '@/adapter/outbound/kysely/schema.js';
import { SavedSiteDirectory } from '@/application/service/site/site-directory.js';
import { SiteTable, type SiteEntry } from '@/application/service/site/site-table.js';
import { startTestDatabase } from '../../../__support__/test-database.js';

const entry = (over: Partial<SiteEntry> & { name: string }): SiteEntry => ({
  aliases: [],
  category: 'shopping',
  homeUrl: `https://www.${over.name}.example/`,
  loginUrl: null,
  passwordLogin: 'unknown',
  notes: '',
  ...over,
});

describe('SavedSiteDirectory', () => {
  let db: Kysely<Database>;
  let stop: () => Promise<void>;
  let directory: SavedSiteDirectory;
  let alice: string;
  let bob: string;

  beforeAll(async () => {
    ({ db, stop } = await startTestDatabase());
    const table = new SiteTable(
      [
        entry({ name: 'mall', homeUrl: 'https://www.mall.example/', loginUrl: 'https://Accounts.Mall.example/in' }),
        entry({ name: 'shared', aliases: ['공유'] }),
      ],
      [],
    );
    directory = new SavedSiteDirectory(new ConfirmedSiteAdapter(db), table);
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

  beforeEach(async () => {
    alice = await seedUser();
    bob = await seedUser();
  });

  describe('isApproved', () => {
    it('[when]:the host is the home host of a table site, [then]:it is approved', async () => {
      expect(await directory.isApproved(alice, 'mall.example')).toBe(true);
    });

    it('[when]:the host is the login host of a table site, [then]:it is approved however it is cased', async () => {
      expect(await directory.isApproved(alice, 'ACCOUNTS.mall.example')).toBe(true);
    });

    it('[when]:the host is written with www, [then]:it is approved as its bare form', async () => {
      expect(await directory.isApproved(alice, 'www.mall.example')).toBe(true);
    });

    it('[when]:the host is a subdomain of an approved host, [then]:it is not approved', async () => {
      expect(await directory.isApproved(alice, 'pay.mall.example')).toBe(false);
    });

    it('[when]:the host is the parent of an approved host, [then]:it is not approved', async () => {
      expect(await directory.isApproved(alice, 'example')).toBe(false);
    });

    it.each(['mall.example:8443', 'evil.example/@mall.example', 'user@mall.example', '203.0.113.7', ''])(
      '[when]:the host is the odd text "%s", [then]:it is not approved',
      async (host) => {
        expect(await directory.isApproved(alice, host)).toBe(false);
      },
    );

    it('[when]:a user confirmed a host, [then]:it is approved for that user', async () => {
      await directory.remember(alice, { name: '내 가게', url: 'https://shop.example/' });
      expect(await directory.isApproved(alice, 'Shop.example')).toBe(true);
    });

    it('[when]:another user confirmed the host, [then]:it is not approved', async () => {
      await directory.remember(alice, { name: '내 가게', url: 'https://only-alice.example/' });
      expect(await directory.isApproved(bob, 'only-alice.example')).toBe(false);
    });
  });

  describe('remember', () => {
    it('[when]:the same site is confirmed twice, [then]:it is stored once and nothing fails', async () => {
      await directory.remember(alice, { name: '내 가게', url: 'https://twice.example/a' });
      await directory.remember(alice, { name: '내 가게', url: 'https://www.twice.example/b' });
      const rows = await db.selectFrom('confirmed_sites').selectAll().where('user_id', '=', alice).execute();
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ host: 'twice.example', name: '내 가게', name_key: '내가게' });
    });

    it('[when]:the URL has no login host, [then]:nothing is stored', async () => {
      await directory.remember(alice, { name: '옛 사이트', url: 'http://plain.example/' });
      const rows = await db.selectFrom('confirmed_sites').selectAll().where('user_id', '=', alice).execute();
      expect(rows).toEqual([]);
    });
  });

  describe('find', () => {
    it('[when]:the name is in the table only, [then]:the table match comes back unconfirmed', async () => {
      const matches = await directory.find(alice, 'mall', '');
      expect(matches).toEqual([
        {
          name: 'mall',
          url: 'https://www.mall.example/',
          loginUrl: 'https://Accounts.Mall.example/in',
          category: 'shopping',
          notes: '',
          confirmed: false,
        },
      ]);
    });

    it('[when]:the user confirmed a site of the same name, [then]:it comes before the table match', async () => {
      await directory.remember(alice, { name: 'Shared', url: 'https://mine.example/home' });
      const matches = await directory.find(alice, 'SHARED', '');
      expect(matches.map((m) => [m.name, m.url, m.confirmed])).toEqual([
        ['Shared', 'https://mine.example/home', true],
        ['shared', 'https://www.shared.example/', false],
      ]);
    });

    it('[when]:another user confirmed a site of that name, [then]:only the table match comes back', async () => {
      await directory.remember(alice, { name: '알리스만', url: 'https://alice-only.example/' });
      expect(await directory.find(bob, '알리스만', '')).toEqual([]);
      expect(await directory.find(alice, ' 알리스 만 ', '')).toHaveLength(1);
    });
  });
});
