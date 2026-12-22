import { loadSeededTexts } from '../../../__support__/agent-texts.js';
import { SiteTable } from '@/application/service/site/site-table.js';
import type { WellKnownSite } from '@/application/port/outbound/well-known-site.port.js';

const site = (over: Partial<WellKnownSite> & { name: string }): WellKnownSite => ({
  aliases: [],
  category: 'shopping',
  homeUrl: `https://www.${over.name}.example/`,
  loginUrl: null,
  notes: '',
  ...over,
});

let ownerWords: readonly string[];

beforeAll(async () => {
  ({
    words: { owner: ownerWords },
  } = await loadSeededTexts());
}, 90_000);

const names = (matches: { name: string }[]): string[] => matches.map((m) => m.name);

const siteTable = new SiteTable();
const tableOf = (entries: WellKnownSite[]) => ({
  find: (name: string, requestText: string, ownerWords: readonly string[]) =>
    siteTable.find(entries, name, requestText, ownerWords),
  hosts: () => siteTable.hosts(entries),
});

describe('SiteTable names and hosts', () => {
  const table = tableOf([
    site({
      name: '네이버 메일',
      aliases: ['naver mail'],
      homeUrl: 'https://mail.naver.com/',
      loginUrl: 'https://nid.naver.com/in',
    }),
    site({ name: '쿠팡 이츠', aliases: ['Coupang EATS'], homeUrl: 'https://www.coupangeats.com/' }),
  ]);

  it('[when]:an English alias in capitals with spaces is used, [then]:it finds the site', () => {
    const found = table.find('  coupang  eats ', '', ownerWords);

    expect(names(found)).toEqual(['쿠팡 이츠']);
  });

  it('[when]:a name with a space is typed without it, [then]:it finds the site', () => {
    const found = table.find('네이버메일', '', ownerWords);

    expect(names(found)).toEqual(['네이버 메일']);
  });

  it('[when]:a name is in no entry, [then]:nothing comes back', () => {
    expect(table.find('없는사이트', '', ownerWords)).toEqual([]);
  });

  it('[when]:the name is empty, [then]:nothing comes back', () => {
    expect(table.find('  ', '매출', ownerWords)).toEqual([]);
  });

  it('[when]:a match comes back, [then]:it carries the home and login address unconfirmed', () => {
    expect(table.find('네이버 메일', '', ownerWords)[0]).toEqual({
      name: '네이버 메일',
      url: 'https://mail.naver.com/',
      loginUrl: 'https://nid.naver.com/in',
      category: 'shopping',
      notes: '',
      confirmed: false,
    });
  });

  it('[when]:the table is listed for hosts, [then]:home and login hosts are in and nothing else', () => {
    const hosts = table.hosts();
    expect(hosts.has('nid.naver.com')).toBe(true);
    expect(hosts.has('www.coupangeats.com')).toBe(true);
    expect(hosts.has('evil.example')).toBe(false);
  });

  it('[when]:an address cannot be parsed, [then]:its host is left out and the others stay', () => {
    const broken = tableOf([
      site({ name: 'x', homeUrl: 'https://[' }),
      site({ name: 'y', homeUrl: 'https://ok.example/' }),
    ]);
    expect(broken.hosts()).toEqual(new Set(['ok.example']));
  });
});

describe('SiteTable lookup rules', () => {
  it('[when]:an alias is shared by two entries of one group, [then]:both come back', () => {
    const table = tableOf([site({ name: 'a', aliases: ['공용'] }), site({ name: 'b', aliases: ['공용'] })]);
    const found = table.find('공용', '', ownerWords);

    expect(names(found)).toEqual(['a', 'b']);
  });

  it('[when]:an owner word is in the request but only customer entries match, [then]:they come back', () => {
    const table = tableOf([site({ name: 'a', aliases: ['공용'] })]);
    const found = table.find('공용', '매출', ownerWords);

    expect(names(found)).toEqual(['a']);
  });

  it('[when]:no owner word is in the request but only owner entries match, [then]:they come back', () => {
    const table = tableOf([site({ name: 'a', aliases: ['공용'], category: 'seller_center' })]);
    const found = table.find('공용', '', ownerWords);

    expect(names(found)).toEqual(['a']);
  });

  it.each(['매출', '정산', '사장님', '매장', '판매자', '셀러', '입점'])(
    '[when]:the request holds %s, [then]:the owner entry wins over the customer one',
    (word) => {
      const table = tableOf([
        site({ name: 'c', aliases: ['공용'] }),
        site({ name: 'o', aliases: ['공용'], category: 'owner_portal' }),
      ]);
      const found = table.find('공용', `이번 ${word} 보여줘`, ownerWords);

      expect(names(found)).toEqual(['o']);
    },
  );
});

describe('SiteTable owner words come from the caller', () => {
  const both = () =>
    tableOf([site({ name: 'c', aliases: ['공용'] }), site({ name: 'o', aliases: ['공용'], category: 'owner_portal' })]);

  it('[when]:an owner word is added to the list, [then]:a request with it prefers the owner entry', () => {
    const found = both().find('공용', '법인 카드 보여줘', ['법인']);

    expect(names(found)).toEqual(['o']);
  });

  it('[when]:the list is empty, [then]:no request prefers the owner entry', () => {
    const found = both().find('공용', '매출 보여줘', []);

    expect(names(found)).toEqual(['c']);
  });
});
