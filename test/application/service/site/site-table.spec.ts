import { SiteTable, type SiteEntry, type SiteOverride } from '@/application/service/site/site-table.js';

const site = (over: Partial<SiteEntry> & { name: string }): SiteEntry => ({
  aliases: [],
  category: 'shopping',
  homeUrl: `https://www.${over.name}.example/`,
  loginUrl: null,
  passwordLogin: 'unknown',
  notes: '',
  ...over,
});

const names = (matches: { name: string }[]): string[] => matches.map((m) => m.name);

describe('SiteTable well-known list', () => {
  const table = SiteTable.load();

  it('[when]:쿠팡이츠 is asked without an owner word, [then]:only the customer site comes back', () => {
    expect(names(table.find('쿠팡이츠', '쿠팡이츠 주문 내역 보여줘'))).toEqual(['쿠팡이츠']);
  });

  it('[when]:쿠팡이츠 is asked with 매출, [then]:only the owner site comes back', () => {
    const matches = table.find('쿠팡이츠', '쿠팡이츠 어제 매출 알려줘');
    expect(names(matches)).toEqual(['쿠팡이츠 스토어']);
    expect(matches[0]).toMatchObject({
      url: 'https://store.coupangeats.com/',
      loginUrl: 'https://store.coupangeats.com/merchant/login',
      category: 'owner_portal',
      confirmed: false,
    });
  });

  it('[when]:배민 is asked with 사장님, [then]:both owner sites come back and not the customer one', () => {
    expect(names(table.find('배민', '배민 사장님 정산 확인'))).toEqual(['배민 사장님광장', '배민셀프서비스']);
  });

  it('[when]:배민 is asked without an owner word, [then]:the customer site comes back', () => {
    expect(names(table.find('배민', '배민 주문'))).toEqual(['배달의민족']);
  });

  it('[when]:an English alias in capitals with spaces is used, [then]:it finds the site', () => {
    expect(names(table.find('  Coupang  EATS ', ''))).toEqual(['쿠팡이츠']);
  });

  it('[when]:a name with a space is typed without it, [then]:it finds the site', () => {
    expect(names(table.find('네이버메일', ''))).toEqual(['네이버 메일']);
  });

  it('[when]:a name is in no entry, [then]:nothing comes back', () => {
    expect(table.find('없는사이트', '')).toEqual([]);
  });

  it('[when]:the name is empty, [then]:nothing comes back', () => {
    expect(table.find('  ', '매출')).toEqual([]);
  });

  it('[when]:the table is listed for hosts, [then]:home and login hosts are in and nothing else', () => {
    const hosts = table.hosts();
    expect(hosts.has('nid.naver.com')).toBe(true);
    expect(hosts.has('store.coupangeats.com')).toBe(true);
    expect(hosts.has('evil.example')).toBe(false);
  });

  it('[when]:the user file is loaded, [then]:it maps 쿠팡 to the coupang home page', () => {
    expect(table.find('쿠팡', '')[0]?.url).toBe('https://www.coupang.com/');
  });
});

describe('SiteTable lookup rules', () => {
  it('[when]:an alias is shared by two entries of one group, [then]:both come back', () => {
    const table = new SiteTable([site({ name: 'a', aliases: ['공용'] }), site({ name: 'b', aliases: ['공용'] })], []);
    expect(names(table.find('공용', ''))).toEqual(['a', 'b']);
  });

  it('[when]:an owner word is in the request but only customer entries match, [then]:they come back', () => {
    const table = new SiteTable([site({ name: 'a', aliases: ['공용'] })], []);
    expect(names(table.find('공용', '매출'))).toEqual(['a']);
  });

  it('[when]:no owner word is in the request but only owner entries match, [then]:they come back', () => {
    const table = new SiteTable([site({ name: 'a', aliases: ['공용'], category: 'seller_center' })], []);
    expect(names(table.find('공용', ''))).toEqual(['a']);
  });

  it.each(['매출', '정산', '사장님', '매장', '판매자', '셀러', '입점'])(
    '[when]:the request holds %s, [then]:the owner entry wins over the customer one',
    (word) => {
      const table = new SiteTable(
        [site({ name: 'c', aliases: ['공용'] }), site({ name: 'o', aliases: ['공용'], category: 'owner_portal' })],
        [],
      );
      expect(names(table.find('공용', `이번 ${word} 보여줘`))).toEqual(['o']);
    },
  );
});

describe('SiteTable merge of the user file', () => {
  const base = (): SiteEntry[] => [
    site({
      name: '가게',
      aliases: ['shop'],
      homeUrl: 'https://www.shop.example/',
      loginUrl: 'https://login.shop.example/in',
      notes: '원래 설명',
    }),
    site({ name: '다른곳', aliases: ['shop2', 'dup'] }),
    site({ name: '또다른곳', aliases: ['dup'] }),
  ];
  const build = (overrides: SiteOverride[]): SiteTable => new SiteTable(base(), overrides);

  it('[when]:the user entry matches by name, [then]:its fields win and the others stay', () => {
    const [match] = build([{ name: '가 게', notes: '내 설명' }]).find('가게', '');
    expect(match).toMatchObject({
      notes: '내 설명',
      url: 'https://www.shop.example/',
      loginUrl: 'https://login.shop.example/in',
    });
  });

  it('[when]:the user entry matches by an alias only one entry has, [then]:that entry is changed', () => {
    const [match] = build([{ name: 'SHOP', notes: '별칭으로' }]).find('가게', '');
    expect(match?.notes).toBe('별칭으로');
  });

  it('[when]:the user alias is shared by two entries, [then]:loading throws', () => {
    expect(() => build([{ name: 'dup', notes: 'x' }])).toThrow(/dup/);
  });

  it('[when]:the user entry matches nothing, [then]:it is added with defaults and found by name and alias', () => {
    const table = build([{ name: '새 가게', aliases: ['newshop'], homeUrl: 'https://my.new.example/start' }]);
    expect(table.find('새가게', '')[0]).toEqual({
      name: '새 가게',
      url: 'https://my.new.example/start',
      loginUrl: null,
      category: 'other',
      notes: '',
      confirmed: false,
    });
    expect(names(table.find('NewShop', ''))).toEqual(['새 가게']);
    expect(table.hosts().has('my.new.example')).toBe(true);
  });

  it('[when]:a user entry has a login url that is not http, [then]:loading throws naming it', () => {
    expect(() => build([{ name: '가게', loginUrl: 'javascript:alert(1)' }])).toThrow(/entry/);
  });

  it.each([
    ['without a home url', { name: '새 가게' }],
    ['with a home url that is not a url', { name: '새 가게', homeUrl: 'not a url' }],
    ['with a home url that is not http', { name: '새 가게', homeUrl: 'ftp://x.example/' }],
    ['without a name', { name: '  ', homeUrl: 'https://x.example/' }],
  ])('[when]:a new user entry comes %s, [then]:loading throws naming it', (_label, override) => {
    expect(() => build([override as SiteOverride])).toThrow(/entry/);
  });

  it('[when]:the user changes the home host, [then]:the researched login url and its host are dropped', () => {
    const table = build([{ name: '가게', homeUrl: 'https://new.example/' }]);
    expect(table.find('가게', '')[0]).toMatchObject({ url: 'https://new.example/', loginUrl: null });
    expect(table.hosts().has('login.shop.example')).toBe(false);
    expect(table.hosts().has('www.shop.example')).toBe(false);
    expect(table.hosts().has('new.example')).toBe(true);
  });

  it('[when]:the user changes the home host and gives a login url, [then]:that login url stays', () => {
    const table = build([{ name: '가게', homeUrl: 'https://new.example/', loginUrl: 'https://new.example/in' }]);
    expect(table.find('가게', '')[0]?.loginUrl).toBe('https://new.example/in');
  });

  it('[when]:the user changes only the path of the home url, [then]:the login url stays', () => {
    const table = build([{ name: '가게', homeUrl: 'https://www.shop.example/main' }]);
    expect(table.find('가게', '')[0]?.loginUrl).toBe('https://login.shop.example/in');
    expect(table.hosts().has('login.shop.example')).toBe(true);
  });

  it('[when]:the user gives aliases, [then]:they replace the old ones', () => {
    const table = build([{ name: '가게', aliases: ['새별칭'] }]);
    expect(names(table.find('새별칭', ''))).toEqual(['가게']);
    expect(table.find('shop', '')).toEqual([]);
  });
});
