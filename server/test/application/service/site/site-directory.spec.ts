import { sql, type Kysely } from 'kysely';
import { ConfirmedSiteAdapter } from '@/adapter/outbound/repository/confirmed-site.adapter.js';
import { WellKnownSiteAdapter } from '@/adapter/outbound/repository/well-known-site.adapter.js';
import type { Database } from '@/adapter/outbound/kysely/schema.js';
import { SiteTable } from '@/application/service/site/site-table.js';
import { SavedSiteDirectory } from '@/application/service/site/site-directory.js';
import { loadSeededTexts } from '../../../__support__/agent-texts.js';
import { startTestDatabase } from '../../../__support__/test-database.js';

describe('SavedSiteDirectory', () => {
  let db: Kysely<Database>;
  let stop: () => Promise<void>;
  let directory: SavedSiteDirectory;
  let ownerWords: readonly string[];

  beforeAll(async () => {
    ({ db, stop } = await startTestDatabase());
    ({
      words: { owner: ownerWords },
    } = await loadSeededTexts());
    await sql`
      INSERT INTO well_known_sites (name, category, home_url, login_url) VALUES
        ('mall', 'shopping', 'https://www.mall.example/', 'https://Accounts.Mall.example/in'),
        ('shared', 'shopping', 'https://www.shared.example/', NULL)`.execute(db);
    await sql`UPDATE well_known_sites SET aliases = ARRAY['공유'] WHERE name = 'shared'`.execute(db);
    directory = new SavedSiteDirectory(new ConfirmedSiteAdapter(db), new WellKnownSiteAdapter(db), new SiteTable());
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

  let alice: string;
  let bob: string;

  beforeEach(async () => {
    alice = await seedUser();
    bob = await seedUser();
  });

  afterEach(async () => {
    await sql`DELETE FROM well_known_sites WHERE name IN ('mover', 'broken', '나중 가게')`.execute(db);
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

    it('[when]:the login address of a row is changed, [then]:the old host is refused and the new one approved at once', async () => {
      await sql`INSERT INTO well_known_sites (name, category, home_url, login_url)
        VALUES ('mover', 'other', 'https://mover.example/', 'https://old-login.mover.example/in')`.execute(db);
      await directory.isApproved(alice, 'old-login.mover.example');

      await sql`UPDATE well_known_sites SET login_url = 'https://new-login.mover.example/in' WHERE name = 'mover'`.execute(
        db,
      );

      expect(await directory.isApproved(alice, 'old-login.mover.example')).toBe(false);
      expect(await directory.isApproved(alice, 'new-login.mover.example')).toBe(true);
    });

    it('[when]:a row has an address that cannot be parsed, [then]:other hosts are still approved', async () => {
      await sql`INSERT INTO well_known_sites (name, category, home_url) VALUES ('broken', 'other', 'https://[')`.execute(
        db,
      );

      expect(await directory.isApproved(alice, 'mall.example')).toBe(true);
    });
  });

  describe('findNameByHost', () => {
    it('[when]:the user confirmed a site with an unrelated name, [then]:that name comes back', async () => {
      await directory.remember(alice, { name: '우리 가게', url: 'https://shop.example/' });

      expect(await directory.findNameByHost(alice, 'shop.example')).toBe('우리 가게');
    });

    it('[when]:the host is the login host of a table site, [then]:the table name comes back', async () => {
      expect(await directory.findNameByHost(alice, 'accounts.mall.example')).toBe('mall');
    });

    it('[when]:several table sites share the login host, [then]:the shortest name comes back', async () => {
      expect(await directory.findNameByHost(alice, 'nid.naver.com')).toBe('네이버');
    });

    it('[when]:the host is unknown, [then]:null comes back', async () => {
      expect(await directory.findNameByHost(alice, 'nowhere.example')).toBeNull();
    });

    it('[when]:another user confirmed the host, [then]:null comes back', async () => {
      await directory.remember(bob, { name: '밥의 가게', url: 'https://bobs.example/' });

      expect(await directory.findNameByHost(alice, 'bobs.example')).toBeNull();
    });

    it('[when]:a user confirmed a table host under another name, [then]:the confirmed name wins', async () => {
      await directory.remember(alice, { name: '내 몰', url: 'https://mall.example/' });

      expect(await directory.findNameByHost(alice, 'mall.example')).toBe('내 몰');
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

    it('[when]:an http site is confirmed, [then]:it is found by name next time so the user is not asked twice', async () => {
      await directory.remember(alice, { name: '옛 사이트', url: 'http://plain.example/home' });

      const matches = await directory.find(alice, '옛사이트', '', ownerWords);

      expect(matches).toEqual([
        {
          name: '옛 사이트',
          url: 'http://plain.example/home',
          loginUrl: null,
          category: 'other',
          notes: '',
          confirmed: true,
        },
      ]);
    });

    it('[when]:an http site is confirmed twice, [then]:it is stored once', async () => {
      await directory.remember(alice, { name: '옛 사이트', url: 'http://dup-plain.example/a' });
      await directory.remember(alice, { name: '옛 사이트', url: 'http://dup-plain.example/b' });
      const rows = await db.selectFrom('confirmed_sites').selectAll().where('user_id', '=', alice).execute();
      expect(rows).toHaveLength(1);
    });

    it.each(['ftp://files.example/', 'not a url', 'http://203.0.113.7/', 'http://host.example:8080/'])(
      '[when]:the url is "%s", [then]:remember refuses it and nothing is stored',
      async (url) => {
        await expect(directory.remember(alice, { name: '이상한 곳', url })).rejects.toThrow('이상한 곳');
        const rows = await db.selectFrom('confirmed_sites').selectAll().where('user_id', '=', alice).execute();
        expect(rows).toEqual([]);
      },
    );
  });

  describe('find', () => {
    it('[when]:the name is in the table only, [then]:the table match comes back unconfirmed', async () => {
      const matches = await directory.find(alice, 'mall', '', ownerWords);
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
      const matches = await directory.find(alice, 'SHARED', '', ownerWords);
      expect(matches.map((m) => [m.name, m.url, m.confirmed])).toEqual([
        ['Shared', 'https://mine.example/home', true],
        ['shared', 'https://www.shared.example/', false],
      ]);
    });

    it('[when]:another user confirmed a site of that name, [then]:only the table match comes back', async () => {
      await directory.remember(alice, { name: '알리스만', url: 'https://alice-only.example/' });
      expect(await directory.find(bob, '알리스만', '', ownerWords)).toEqual([]);
    });

    it('[when]:the owner asks with spaces inside the name, [then]:the saved site is found', async () => {
      await directory.remember(alice, { name: '알리스만', url: 'https://alice-only.example/' });

      const matches = await directory.find(alice, ' 알리스 만 ', '', ownerWords);

      expect(matches).toHaveLength(1);
    });

    it('[when]:쿠팡이츠 is asked without an owner word, [then]:only the customer site comes back', async () => {
      const matches = await directory.find(alice, '쿠팡이츠', '쿠팡이츠 주문 내역 보여줘', ownerWords);
      expect(matches.map((m) => m.name)).toEqual(['쿠팡이츠']);
    });

    it('[when]:쿠팡이츠 is asked with 매출, [then]:only the owner site comes back', async () => {
      const matches = await directory.find(alice, '쿠팡이츠', '쿠팡이츠 어제 매출 알려줘', ownerWords);
      expect(matches).toHaveLength(1);
      expect(matches[0]).toMatchObject({
        name: '쿠팡이츠 스토어',
        url: 'https://store.coupangeats.com/',
        loginUrl: 'https://store.coupangeats.com/merchant/login',
        category: 'owner_portal',
        confirmed: false,
      });
    });

    it('[when]:배민 is asked with 사장님, [then]:both owner sites come back and not the customer one', async () => {
      const matches = await directory.find(alice, '배민', '배민 사장님 정산 확인', ownerWords);
      expect(matches.map((m) => m.name)).toEqual(['배민 사장님광장', '배민셀프서비스']);
    });

    it('[when]:쿠팡 is asked, [then]:the seeded row holds the coupang home page', async () => {
      expect((await directory.find(alice, '쿠팡', '', ownerWords))[0]?.url).toBe('https://www.coupang.com/');
    });

    it('[when]:a row is added after the directory was built, [then]:the next lookup finds it without a restart', async () => {
      await directory.find(alice, '나중 가게', '', ownerWords);

      await sql`INSERT INTO well_known_sites (name, aliases, category, home_url)
        VALUES ('나중 가게', ARRAY['later'], 'other', 'https://later.example/')`.execute(db);

      expect((await directory.find(alice, 'LATER', '', ownerWords)).map((m) => m.name)).toEqual(['나중 가게']);
    });
  });
});
