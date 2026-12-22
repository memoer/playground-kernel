import { Logger } from '@nestjs/common';
import {
  PermissionPolicy,
  type PermissionAction,
  type PermissionContext,
} from '@/application/service/agent/permission-policy.js';
import type { ElementFacts } from '@/application/port/outbound/browser-page.port.js';
import type { PermissionLevel } from '@/domain/enums/permission-level.js';
import { loadSeededTexts } from '../../../__support__/agent-texts.js';

const policy = new PermissionPolicy();
let words: PermissionContext['words'];

beforeAll(async () => {
  ({ words } = await loadSeededTexts());
}, 90_000);

function facts(overrides: Partial<ElementFacts> = {}): ElementFacts {
  return {
    name: '',
    tag: 'button',
    role: null,
    inputType: null,
    href: null,
    formMethod: null,
    formAction: null,
    isSearch: false,
    isGuarded: false,
    pageUrl: 'https://shop.example.kr/home',
    ...overrides,
  };
}

function context(overrides: Partial<PermissionContext> = {}): PermissionContext {
  return {
    hostApproved: false,
    seenUrls: new Set(),
    get words() {
      return words;
    },
    ...overrides,
  };
}

const read = { tool: 'click', effect: 'read' } as const;
const pressAt = { tool: 'click_at', effect: 'read', pressEnter: false } as const;
const enterAt = { tool: 'click_at', effect: 'read', pressEnter: true } as const;
const drag = { tool: 'drag', effect: 'read' } as const;
const link = (name: string, href = 'https://shop.example.kr/a') => facts({ name, tag: 'a', href });
const typing = (pressEnter: boolean): PermissionAction => ({ tool: 'type', effect: 'read', pressEnter });
const open = (url: string, effect: 'read' | 'change' = 'read'): PermissionAction => ({
  tool: 'open_url',
  effect,
  url,
});

describe('PermissionPolicy at ask_before_changes', () => {
  const level: PermissionLevel = 'ask_before_changes';

  const cases: [string, PermissionAction, ElementFacts | null, PermissionContext, boolean, string][] = [
    ['declared_change', { tool: 'click', effect: 'change' }, link('상세보기'), context(), true, 'declared_change'],
    ['unseen_target click_at', pressAt, null, context(), true, 'unseen_target'],
    ['drag from a harmless name', drag, facts({ name: '사진' }), context(), false, 'no_change_word'],
    ['drag from an empty name', drag, facts({ name: '' }), context(), false, 'no_change_word'],
    ['drag from a name with a change word', drag, facts({ name: '밀어서 결제하기' }), context(), true, 'change_word'],
    [
      'drag from a link with a change word in its path',
      drag,
      link('여기', 'https://shop.example.kr/account/delete'),
      context(),
      true,
      'change_word',
    ],
    [
      'click_at with a line break in a POST form',
      enterAt,
      facts({ tag: 'input', inputType: 'text', formMethod: 'post' }),
      context({ hostApproved: true }),
      true,
      'form_submit',
    ],
    [
      'click_at with a line break in a GET form',
      enterAt,
      facts({ tag: 'input', inputType: 'text', formMethod: 'get' }),
      context(),
      false,
      'form_submit',
    ],
    [
      'click_at with a line break outside a form',
      enterAt,
      facts({ tag: 'input', inputType: 'text' }),
      context({ hostApproved: true }),
      true,
      'typing',
    ],
    ['declared_change drag', { tool: 'drag', effect: 'change' }, facts(), context(), true, 'declared_change'],
    ['click_at on a harmless name', pressAt, facts({ name: '확인' }), context(), false, 'no_change_word'],
    ['click_at on an empty name', pressAt, facts({ name: '' }), context(), false, 'no_change_word'],
    ['click_at on a change word', pressAt, facts({ name: '주문하기' }), context(), true, 'change_word'],
    ['click_at on a reading link', pressAt, link('주문내역'), context(), false, 'read_name'],
    ['read_name', read, link('주문내역'), context(), false, 'read_name'],
    ['read_name english', read, link('Order history'), context(), false, 'read_name'],
    ['read_name on a tab', read, facts({ name: '결제 목록', role: 'tab' }), context(), false, 'read_name'],
    [
      'read_name beats a change word in the path',
      read,
      link('주문내역', 'https://shop.example.kr/orders/cancel'),
      context(),
      false,
      'read_name',
    ],
    ['change_word in name', read, facts({ name: '주문하기' }), context(), true, 'change_word'],
    ['change_word english any case', read, facts({ name: 'DELETE account' }), context(), true, 'change_word'],
    [
      'change_word in form action',
      read,
      facts({
        name: 'Go',
        formMethod: 'get',
        inputType: 'submit',
        formAction: 'https://shop.example.kr/cart/checkout',
      }),
      context(),
      true,
      'change_word',
    ],
    [
      'change_word in link path',
      read,
      link('여기', 'https://shop.example.kr/account/삭제'),
      context(),
      true,
      'change_word',
    ],
    [
      'change_word percent-encoded in path',
      read,
      link('여기', 'https://shop.example.kr/%EC%82%AD%EC%A0%9C'),
      context(),
      true,
      'change_word',
    ],
    ['change_word across a zero-width character', read, facts({ name: '삭\u200B제' }), context(), true, 'change_word'],
    [
      'change_word in a long name',
      read,
      facts({ name: `${'좋은 말 '.repeat(5000)}결제` }),
      context(),
      true,
      'change_word',
    ],
    [
      'no_change_word submit in a GET form',
      read,
      facts({ name: 'Go', inputType: 'submit', formMethod: 'get' }),
      context(),
      false,
      'no_change_word',
    ],
    [
      'no_change_word submit in a POST form',
      read,
      facts({ name: '확인', inputType: 'submit', formMethod: 'post' }),
      context(),
      false,
      'no_change_word',
    ],
    [
      'form_submit Enter in a GET form',
      typing(true),
      facts({ tag: 'input', inputType: 'text', formMethod: 'get' }),
      context(),
      false,
      'form_submit',
    ],
    [
      'form_submit Enter in a POST form',
      typing(true),
      facts({ tag: 'input', inputType: 'text', formMethod: 'post' }),
      context(),
      true,
      'form_submit',
    ],
    ['no_change_word link', read, link('홈'), context(), false, 'no_change_word'],
    ['no_change_word switch', read, facts({ name: '알림', role: 'switch' }), context(), false, 'no_change_word'],
    ['no_change_word javascript link', read, link('홈', 'javascript:void(0)'), context(), false, 'no_change_word'],
    [
      'typing on an approved host',
      typing(false),
      facts({ tag: 'input', inputType: 'text' }),
      context({ hostApproved: true }),
      false,
      'typing',
    ],
    ['typing on another host', typing(false), facts({ tag: 'input', inputType: 'text' }), context(), true, 'typing'],
    [
      'typing Enter outside a form in a search field',
      typing(true),
      facts({ tag: 'input', inputType: 'search', isSearch: true }),
      context(),
      false,
      'typing',
    ],
    [
      'typing Enter outside a form elsewhere',
      typing(true),
      facts({ tag: 'input', inputType: 'text' }),
      context({ hostApproved: true }),
      true,
      'typing',
    ],
    ['no_change_word unclear button', read, facts({ name: '확인' }), context(), false, 'no_change_word'],
    ['no_change_word empty name', read, facts({ name: '' }), context(), false, 'no_change_word'],
    ['change_word beside an unclear word', read, facts({ name: '결제 확인' }), context(), true, 'change_word'],
    [
      'declared_change on an unclear button',
      { tool: 'click', effect: 'change' },
      facts({ name: '확인' }),
      context(),
      true,
      'declared_change',
    ],
    ['unseen_target missing element', read, null, context(), true, 'unseen_target'],
    ['english word inside a longer word', read, facts({ name: 'Postal code' }), context(), false, 'no_change_word'],
    ['english word ending a longer word', read, facts({ name: 'Prepay view' }), context(), false, 'no_change_word'],
    ['english whole word', read, facts({ name: 'search and pay' }), context(), true, 'change_word'],
    ['not covered: reading never asks', { tool: 'read_page' }, null, context(), false, 'no_action'],
    ['log_in', { tool: 'log_in', keptLogin: true }, null, context(), false, 'login'],
  ];

  it.each(cases)('[when]:%s, [then]:decides the rule', (_name, action, elementFacts, ctx, ask, rule) => {
    expect(policy.decide(level, action, elementFacts, ctx)).toEqual({ ask, rule });
  });

  it('[when]:a change word is in the path of an open_url, [then]:asks', () => {
    const decision = policy.decide(
      level,
      open('https://shop.example.kr/cart/checkout'),
      null,
      context({ hostApproved: true }),
    );
    expect(decision).toEqual({ ask: true, rule: 'change_word' });
  });

  it('[when]:an open_url path holds an english word inside a longer word, [then]:is free on an approved host', () => {
    const decision = policy.decide(
      level,
      open('https://shop.example.kr/postal/list'),
      null,
      context({ hostApproved: true }),
    );
    expect(decision.ask).toBe(false);
  });

  it('[when]:open_url targets an approved host, [then]:is free', () => {
    const approved = context({ hostApproved: true });

    const decision = policy.decide(level, open('https://shop.example.kr/'), null, approved);

    expect(decision.ask).toBe(false);
  });

  it('[when]:open_url targets an unknown host, [then]:asks', () => {
    const decision = policy.decide(level, open('https://unknown.example.kr/'), null, context());

    expect(decision).toEqual({ ask: true, rule: 'open_url' });
  });

  it('[when]:open_url targets an exact url seen in the run, [then]:is free', () => {
    const seen = context({ seenUrls: new Set(['https://unknown.example.kr/page?id=1']) });
    const decision = policy.decide(level, open('https://unknown.example.kr/page?id=1'), null, seen);

    expect(decision.ask).toBe(false);
  });

  it('[when]:open_url differs from a seen url by its path, [then]:asks', () => {
    const seen = context({ seenUrls: new Set(['https://unknown.example.kr/page']) });
    const decision = policy.decide(level, open('https://unknown.example.kr/other'), null, seen);

    expect(decision.ask).toBe(true);
  });

  it('[when]:the model declares a change on a harmless open_url, [then]:asks', () => {
    const decision = policy.decide(
      level,
      open('https://shop.example.kr/', 'change'),
      null,
      context({ hostApproved: true }),
    );
    expect(decision).toEqual({ ask: true, rule: 'declared_change' });
  });

  it('[when]:the model declares a change on a harmless link, [then]:asks', () => {
    const decision = policy.decide(level, { tool: 'click', effect: 'change' }, link('홈'), context());

    expect(decision.ask).toBe(true);
  });
});

describe('PermissionPolicy refusals', () => {
  const levels: PermissionLevel[] = ['ask_every_time', 'ask_before_changes', 'allow_all'];
  const urls = [
    'http://127.0.0.1/',
    'https://192.168.0.1/admin',
    'http://10.0.0.5:8080/',
    'https://[::1]/',
    'http://localhost:3000/',
    'http://localhost./',
    'http://app.localhost/',
    'https://intranet/',
    'http://2130706433/',
    'ftp://shop.example.kr/',
    'javascript:alert(1)',
    'not a url',
  ];

  describe.each(levels)('at %s', (level) => {
    it.each(urls)('[when]:open_url is %s, [then]:refuses without asking', (url) => {
      const seenUrls = new Set([url]);

      const decision = policy.decide(level, open(url), null, context({ hostApproved: true, seenUrls }));

      expect(decision).toEqual({ ask: false, rule: 'url_not_allowed', refused: 'URL_NOT_ALLOWED' });
    });
  });
});

describe('PermissionPolicy at ask_every_time', () => {
  const level: PermissionLevel = 'ask_every_time';
  const acting: PermissionAction[] = [
    open('https://shop.example.kr/'),
    { tool: 'click', effect: 'read' },
    { tool: 'type', effect: 'read', pressEnter: false },
    { tool: 'click_at', effect: 'read', pressEnter: false },
    { tool: 'drag', effect: 'read' },
    { tool: 'log_in', keptLogin: true },
  ];

  it.each(acting)('[when]:the tool is $tool, [then]:asks', (action) => {
    const approved = context({ hostApproved: true });

    const decision = policy.decide(level, action, link('주문내역'), approved);

    expect(decision).toEqual({ ask: true, rule: 'ask_every_time' });
  });

  const quiet: PermissionAction[] = [
    { tool: 'read_page' },
    { tool: 'look' },
    { tool: 'scroll' },
    { tool: 'log_in', keptLogin: false },
  ];

  it.each(quiet)('[when]:the tool is $tool, [then]:does not ask', (action) => {
    const decision = policy.decide(level, action, null, context());

    expect(decision.ask).toBe(false);
  });
});

describe('PermissionPolicy at allow_all', () => {
  it.each([
    { tool: 'click', effect: 'change' },
    { tool: 'type', effect: 'change', pressEnter: true },
    { tool: 'click_at', effect: 'change', pressEnter: false },
    { tool: 'drag', effect: 'change' },
    { tool: 'open_url', effect: 'change', url: 'https://unknown.example.kr/checkout' },
  ] satisfies PermissionAction[])('[when]:the tool is $tool, [then]:never asks', (action) => {
    const payment = facts({ name: '결제' });

    const decision = policy.decide('allow_all', action, payment, context());

    expect(decision).toEqual({ ask: false, rule: 'allow_all' });
  });
});

describe('PermissionPolicy logging', () => {
  it('[when]:a decision is made, [then]:logs the rule and no page text', () => {
    const spy = vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    const secret = facts({ name: '비밀스러운 이름' });
    policy.decide('ask_before_changes', read, secret, context());
    const lines = spy.mock.calls.map((call) => JSON.stringify(call));
    spy.mockRestore();
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('no_change_word');
    expect(lines[0]).not.toContain('비밀스러운');
  });
});

describe('PermissionPolicy words are text', () => {
  const custom = (change: string[]): PermissionContext['words'] => ({
    change,
    readEnding: [],
    owner: [],
  });
  const decideName = (name: string, change: string[]) => {
    const element = facts({ name });
    const words = custom(change);
    return policy.decide('ask_before_changes', read, element, context({ words }));
  };

  it('[when]:a change word holds a dot, [then]:it matches only the dot itself', () => {
    expect(decideName('a.c', ['a.c'])).toEqual({ ask: true, rule: 'change_word' });
    expect(decideName('abc', ['a.c']).rule).not.toBe('change_word');
  });

  it('[when]:a change word is an unbalanced bracket, [then]:it matches as text and nothing throws', () => {
    expect(decideName('pay(now', ['pay(now'])).toEqual({ ask: true, rule: 'change_word' });
    expect(decideName('pay', ['pay(now']).rule).not.toBe('change_word');
  });

  it('[when]:a change word is a wildcard, [then]:it does not match everything', () => {
    expect(decideName('hello', ['.*']).rule).not.toBe('change_word');
  });

  it('[when]:a word is edited to english, [then]:it matches whole words only', () => {
    expect(decideName('prepaying', ['pay']).rule).not.toBe('change_word');
    expect(decideName('pay now', ['pay'])).toEqual({ ask: true, rule: 'change_word' });
  });

  it('[when]:a word is edited to korean, [then]:it matches anywhere in the name', () => {
    expect(decideName('선물결제하기', ['결제'])).toEqual({ ask: true, rule: 'change_word' });
  });

  it('[when]:a word is written in capitals, [then]:it still matches the lowered name', () => {
    expect(decideName('pay now', ['PAY'])).toEqual({ ask: true, rule: 'change_word' });
  });
});
