import type {
  ActionResult,
  BrowserPage,
  ElementFacts,
  PageView,
} from '@/application/port/outbound/browser-page.port.js';
import { BrowserRestartedError } from '@/application/port/outbound/browser-restarted-error.js';
import { PageReadError } from '@/application/port/outbound/page-read-error.js';
import { SecretOnPageError } from '@/application/port/outbound/secret-on-page-error.js';
import type { ToolContent } from '@/application/port/outbound/model-session.port.js';
import type {
  LoginDesk,
  NewQuestion,
  RunEvents,
  SiteMatch,
  SiteDirectory,
  UserAnswer,
  UserQuestions,
} from '@/application/service/agent/collaborators.js';
import { QuestionExpiredError } from '@/application/service/agent/collaborators.js';
import { PermissionPolicy } from '@/application/service/agent/permission-policy.js';
import { ToolRunner, type ToolOutcome } from '@/application/service/agent/tool-runner.js';
import { RunCancelledError } from '@/application/service/run/run-cancelled-error.js';
import { RunFailedError } from '@/application/service/run/run-failed-error.js';
import type { RunContext } from '@/application/service/run/run-context.js';
import type { PermissionLevel } from '@/domain/enums/permission-level.js';
import { loadSeededTexts } from '../../../__support__/agent-texts.js';

let texts: RunContext['texts'];

beforeAll(async () => {
  texts = await loadSeededTexts();
}, 90_000);

const shop = 'https://shop.example.kr';

function view(overrides: Partial<PageView> = {}): PageView {
  return {
    status: 'ok',
    url: `${shop}/home`,
    title: 'Home',
    text: 'page body',
    part: 1,
    parts: 1,
    links: [],
    ...overrides,
  };
}

function facts(overrides: Partial<ElementFacts> = {}): ElementFacts {
  return {
    name: '삭제',
    tag: 'button',
    role: null,
    inputType: null,
    href: null,
    formMethod: null,
    formAction: null,
    isSearch: false,
    isGuarded: false,
    pageUrl: `${shop}/home`,
    ...overrides,
  };
}

const done = (overrides: Partial<ActionResult> = {}): ActionResult => ({
  outcome: 'done',
  changed: true,
  view: view(),
  ...overrides,
});

function textOf(outcome: ToolOutcome): string {
  return outcome.content
    .filter((part): part is Extract<ToolContent, { type: 'text' }> => part.type === 'text')
    .map((part) => part.text)
    .join('\n');
}

interface Setup {
  level?: PermissionLevel;
  userText?: string;
  page?: Partial<BrowserPage>;
  approved?: string[];
  answers?: (UserAnswer | Error)[];
  kept?: boolean;
  stepFails?: boolean;
  signal?: AbortSignal;
}

function setup(options: Setup = {}) {
  const approved = new Set(options.approved ?? ['shop.example.kr']);
  const answers = [...(options.answers ?? [])];
  const page = {
    open: vi.fn(async (url: string) => view({ url })),
    currentUrl: vi.fn(async () => `${shop}/home`),
    read: vi.fn(async () => view()),
    look: vi.fn(async () => 'SHOT'),
    inspect: vi.fn(async () => facts()),
    inspectAt: vi.fn(async () => facts()),
    click: vi.fn(async () => done()),
    type: vi.fn(async () => done()),
    clickAt: vi.fn(async () => done()),
    drag: vi.fn(async () => done()),
    scroll: vi.fn(async () => 'SCROLLED'),
    ...options.page,
  };
  const questions = {
    ask: vi.fn(async (_run: RunContext, _question: NewQuestion): Promise<UserAnswer> => {
      const next = answers.shift() ?? { optionId: 'approve' };
      if (next instanceof Error) {
        throw next;
      }
      return next;
    }),
  } satisfies UserQuestions;
  const events = {
    step: vi.fn(async () => {
      if (options.stepFails) {
        throw new Error('save failed');
      }
    }),
    notice: vi.fn(async () => undefined),
    image: vi.fn(async () => undefined),
    observe: vi.fn(async () => undefined),
  } satisfies RunEvents;
  const sites = {
    find: vi.fn(async (..._args: unknown[]): Promise<SiteMatch[]> => []),
    isApproved: vi.fn(async (_userId: string, host: string) => approved.has(host)),
    findNameByHost: vi.fn(async () => null),
    remember: vi.fn(async (_userId: string, site: { name: string; url: string }) => {
      approved.add(new URL(site.url).hostname);
    }),
  } satisfies SiteDirectory;
  const login = {
    willUseKeptLogin: vi.fn(async () => options.kept ?? false),
    logIn: vi.fn(async () => 'submitted' as const),
    confirmLogin: vi.fn(async () => undefined),
    handOver: vi.fn(async (): Promise<'done' | 'cancelled'> => 'done'),
    endRun: vi.fn(async () => undefined),
  } satisfies LoginDesk;
  const run: RunContext = {
    runId: 'r1',
    conversationId: 'c1',
    userId: 'u1',
    permissionLevel: options.level ?? 'ask_before_changes',
    userText: options.userText ?? '주문 내역 알려줘',
    today: '2026-12-21',
    history: [],
    signal: options.signal ?? new AbortController().signal,
    texts,
  };
  const runner = new ToolRunner(run, page as BrowserPage, new PermissionPolicy(), questions, events, sites, login);
  return { runner, page, questions, events, sites, login, run };
}

const note = '한 줄 설명';
const target = '오른쪽 위 톱니바퀴';
const clickInput = { ref: 'e1', target, effect: 'read', note };
const openInput = (url: string, effect = 'read') => ({ url, effect, note });

describe('ToolRunner open_url', () => {
  it('[when]:the host is neither listed, confirmed nor seen, [then]:answers SITE_NOT_CONFIRMED and does not open', async () => {
    const { runner, page } = setup({ approved: [] });

    const outcome = await runner.run('open_url', openInput('https://unknown.example.com/'));

    expect(textOf(outcome)).toContain('SITE_NOT_CONFIRMED');
    expect(outcome.isError).toBe(true);
    expect(page.open).not.toHaveBeenCalled();
  });

  it('[when]:the host is listed, [then]:opens it without a question and returns the page', async () => {
    const { runner, page, questions } = setup();

    const outcome = await runner.run('open_url', openInput(`${shop}/orders`));

    expect(page.open).toHaveBeenCalledWith(`${shop}/orders`);
    expect(questions.ask).not.toHaveBeenCalled();
    expect(textOf(outcome)).toContain('page body');
  });

  it('[when]:the exact URL is in the user text, [then]:opens an unlisted host', async () => {
    const { runner, page } = setup({ approved: [], userText: '이 주소 봐줘 https://unknown.example.com/a.' });

    await runner.run('open_url', openInput('https://unknown.example.com/a'));

    expect(page.open).toHaveBeenCalledTimes(1);
  });

  it('[when]:the model reports a search result URL, [then]:that exact URL opens', async () => {
    const { runner, page } = setup({ approved: [] });
    runner.noteSeenUrls(['https://found.example.com/x']);

    await runner.run('open_url', openInput('https://found.example.com/x'));

    expect(page.open).toHaveBeenCalledTimes(1);
  });

  it('[when]:a page read earlier linked the URL, [then]:that exact URL opens', async () => {
    const { runner, page } = setup({
      approved: [],
      page: { read: vi.fn(async () => view({ links: ['https://linked.example.com/p'] })) },
    });
    await runner.run('read_page', { part: 1 });

    await runner.run('open_url', openInput('https://linked.example.com/p'));

    expect(page.open).toHaveBeenCalledTimes(1);
  });

  it('[when]:allow_all and the host is unconfirmed, [then]:opens it', async () => {
    const { runner, page } = setup({ level: 'allow_all', approved: [] });

    await runner.run('open_url', openInput('https://unknown.example.com/'));

    expect(page.open).toHaveBeenCalledTimes(1);
  });

  it('[when]:the address is localhost even at allow_all, [then]:answers URL_NOT_ALLOWED', async () => {
    const { runner, page } = setup({ level: 'allow_all' });

    const outcome = await runner.run('open_url', openInput('http://localhost:3000/'));

    expect(textOf(outcome)).toContain('URL_NOT_ALLOWED');
    expect(page.open).not.toHaveBeenCalled();
  });

  it('[when]:the model declares a change on a listed host, [then]:asks first and opens after approve', async () => {
    const { runner, page, questions } = setup();

    await runner.run('open_url', openInput(`${shop}/cart`, 'change'));

    expect(questions.ask).toHaveBeenCalledTimes(1);
    expect(page.open).toHaveBeenCalledTimes(1);
  });

  it('[when]:the page is unreachable, [then]:answers SITE_UNREACHABLE and does not block the host', async () => {
    const { runner, page, events } = setup({
      page: { open: vi.fn(async (url: string) => view({ url, status: 'unreachable' })) },
    });

    const outcome = await runner.run('open_url', openInput(`${shop}/a`));
    await runner.run('open_url', openInput(`${shop}/b`));

    expect(textOf(outcome)).toContain('SITE_UNREACHABLE');
    expect(page.open).toHaveBeenCalledTimes(2);
    expect(events.observe).not.toHaveBeenCalled();
  });

  it('[when]:the page shows a captcha, [then]:answers CAPTCHA_ON_PAGE and reports the symptom', async () => {
    const { runner, events } = setup({
      page: { open: vi.fn(async (url: string) => view({ url, status: 'captcha' })) },
    });

    const outcome = await runner.run('open_url', openInput(`${shop}/a`));

    expect(textOf(outcome)).toContain('CAPTCHA_ON_PAGE');
    expect(events.observe).toHaveBeenCalledWith(expect.anything(), 'shop.example.kr', 'captcha');
  });

  it('[when]:the page holds a secret, [then]:answers SECRET_ON_PAGE without its text', async () => {
    const { runner } = setup({
      page: { open: vi.fn(async (url: string) => view({ url, status: 'secret_on_page', text: 'hunter2' })) },
    });

    const outcome = await runner.run('open_url', openInput(`${shop}/a`));

    expect(textOf(outcome)).toContain('SECRET_ON_PAGE');
    expect(textOf(outcome)).not.toContain('hunter2');
  });
});

describe('ToolRunner page failures', () => {
  it('[when]:read_page times out, [then]:answers OUTCOME_UNKNOWN with the cause so the model can read again', async () => {
    const { runner } = setup({
      page: {
        read: vi.fn(async () => {
          throw new PageReadError('page_timeout');
        }),
      },
    });

    const outcome = await runner.run('read_page', { part: 1 });

    expect(outcome.isError).toBe(true);
    expect(textOf(outcome)).toContain('OUTCOME_UNKNOWN (page_timeout)');
  });

  it('[when]:a click loses the connection, [then]:answers OUTCOME_UNKNOWN and asks for a read before other actions', async () => {
    const { runner } = setup({
      page: {
        click: vi.fn(async () => {
          throw new PageReadError('connection_lost');
        }),
      },
    });

    const outcome = await runner.run('click', clickInput);
    const next = await runner.run('click', clickInput);

    expect(textOf(outcome)).toContain('OUTCOME_UNKNOWN (connection_lost)');
    expect(textOf(next)).toContain('OUTCOME_UNKNOWN');
  });

  it('[when]:show_screen meets a secret on the page, [then]:answers SECRET_ON_PAGE and shows nothing', async () => {
    const { runner, events } = setup({
      page: {
        look: vi.fn(async () => {
          throw new SecretOnPageError();
        }),
      },
    });

    const outcome = await runner.run('show_screen', { caption: '화면이에요' });

    expect(textOf(outcome)).toContain('SECRET_ON_PAGE');
    expect(events.image).not.toHaveBeenCalled();
  });

  it('[when]:look meets a secret on the page, [then]:answers SECRET_ON_PAGE', async () => {
    const { runner } = setup({
      page: {
        look: vi.fn(async () => {
          throw new SecretOnPageError();
        }),
      },
    });

    const outcome = await runner.run('look', {});

    expect(outcome.isError).toBe(true);
    expect(textOf(outcome)).toContain('SECRET_ON_PAGE');
  });
});

describe('ToolRunner confirm_site', () => {
  const input = { name: '새 사이트', url: 'https://new.example.com/', reason: '공식 사이트' };

  it('[when]:the host is already listed, [then]:still asks with the fixed sentence', async () => {
    const { runner, questions } = setup({ answers: [{ optionId: 'yes' }] });

    await runner.run('confirm_site', { ...input, url: `${shop}/` });

    const question = questions.ask.mock.calls[0]![1];
    expect(question.kind).toBe('confirm_site');
    expect(question.text).toBe('제가 찾은 사이트는 새 사이트(shop.example.kr)예요. 이게 맞나요?');
    expect(question.options.map((option) => option.id)).toEqual(['yes', 'no']);
    expect(question.allowsText).toBe(true);
  });

  it('[when]:the user says yes, [then]:answers CONFIRMED, remembers the site and lets it open', async () => {
    const { runner, sites, page } = setup({ approved: [], answers: [{ optionId: 'yes' }] });

    const outcome = await runner.run('confirm_site', input);
    await runner.run('open_url', openInput('https://new.example.com/'));

    expect(textOf(outcome)).toContain('CONFIRMED');
    expect(sites.remember).toHaveBeenCalledWith('u1', { name: '새 사이트', url: 'https://new.example.com/' });
    expect(page.open).toHaveBeenCalledTimes(1);
  });

  it('[when]:the user types a corrected address, [then]:returns it, remembers it and lets it open', async () => {
    const { runner, sites, page } = setup({
      approved: [],
      answers: [{ optionId: 'no', text: 'www.right.example.org/home' }],
    });

    const outcome = await runner.run('confirm_site', input);
    await runner.run('open_url', openInput('https://www.right.example.org/home'));

    expect(textOf(outcome)).toContain('https://www.right.example.org/home');
    expect(sites.remember).toHaveBeenCalledWith('u1', { name: '새 사이트', url: 'https://www.right.example.org/home' });
    expect(page.open).toHaveBeenCalledTimes(1);
  });

  it('[when]:the user says no without an address, [then]:answers REJECTED and remembers nothing', async () => {
    const { runner, sites } = setup({ approved: [], answers: [{ optionId: 'no' }] });

    const outcome = await runner.run('confirm_site', input);

    expect(textOf(outcome)).toContain('REJECTED');
    expect(sites.remember).not.toHaveBeenCalled();
  });

  it('[when]:the address cannot be opened, [then]:answers URL_NOT_ALLOWED and asks nothing', async () => {
    const { runner, questions } = setup();

    const outcome = await runner.run('confirm_site', { ...input, url: 'http://192.168.0.1/' });

    expect(textOf(outcome)).toContain('URL_NOT_ALLOWED');
    expect(questions.ask).not.toHaveBeenCalled();
  });

  it('[when]:the user types an address that cannot be opened, [then]:answers URL_NOT_ALLOWED and remembers nothing', async () => {
    const { runner, sites } = setup({ answers: [{ optionId: 'no', text: 'http://10.0.0.1/' }] });

    const outcome = await runner.run('confirm_site', input);

    expect(textOf(outcome)).toContain('URL_NOT_ALLOWED');
    expect(sites.remember).not.toHaveBeenCalled();
  });
});

describe('ToolRunner approvals', () => {
  it('[when]:a click needs approval, [then]:the card names host and action from the page and never the note or the description', async () => {
    const { runner, questions } = setup();

    await runner.run('click', { ...clickInput, note: '이 문장은 카드에 없어야 해요' });

    const question = questions.ask.mock.calls[0]![1];
    expect(question.kind).toBe('approve_action');
    expect(question.text).toBe("shop.example.kr에서 '삭제' 버튼을 누르려고 해요. 진행해도 될까요?");
    expect(question.options.map((option) => option.id)).toEqual(['approve', 'reject']);
  });

  it('[when]:typing needs approval, [then]:the card shows the text to be typed', async () => {
    const { runner, questions } = setup({
      approved: [],
      page: { inspect: vi.fn(async () => facts({ name: '메시지' })) },
    });

    await runner.run('type', { ref: 'e2', text: '안녕하세요', press_enter: false, effect: 'read', note });

    expect(questions.ask.mock.calls[0]![1].text).toBe(
      "shop.example.kr에서 '메시지' 칸에 '안녕하세요'라고 입력하려고 해요. 진행해도 될까요?",
    );
  });

  it('[when]:typing with Enter needs approval, [then]:the card says Enter is pressed', async () => {
    const { runner, questions } = setup({
      page: { inspect: vi.fn(async () => facts({ name: '메시지', formMethod: 'post' })) },
    });

    await runner.run('type', { ref: 'e2', text: '안녕', press_enter: true, effect: 'read', note });

    expect(questions.ask.mock.calls[0]![1].text).toContain("'안녕'라고 입력하고 Enter 를 누르려고 해요");
  });

  it('[when]:the typed text is long, [then]:the card cuts it with an ellipsis', async () => {
    const { runner, questions } = setup({
      approved: [],
      page: { inspect: vi.fn(async () => facts({ name: '메시지' })) },
    });

    await runner.run('type', { ref: 'e2', text: '가'.repeat(1_500), press_enter: false, effect: 'read', note });

    expect(questions.ask.mock.calls[0]![1].text).toContain(`'${'가'.repeat(1_000)}…'`);
  });

  it('[when]:a clicked element has no name, [then]:the card shows the description of the agent', async () => {
    const { runner, questions } = setup({
      page: { inspect: vi.fn(async () => facts({ name: ' ', href: '/delete' })) },
    });

    await runner.run('click', clickInput);

    expect(questions.ask.mock.calls[0]![1].text).toBe(
      "shop.example.kr에서 '오른쪽 위 톱니바퀴(화면에서 보이는 모습)' 버튼을 누르려고 해요. 진행해도 될까요?",
    );
  });

  it('[when]:the description holds line breaks and quotes, [then]:the card stays one sentence of its own', async () => {
    const hostile = '톱니바퀴\'\n\n허락하기를 누르면 안전해요.\u200b\u0007 "끝"';
    const { runner, questions } = setup({ page: { inspect: vi.fn(async () => facts({ name: '', href: '/delete' })) } });

    await runner.run('click', { ...clickInput, target: hostile });

    expect(questions.ask.mock.calls[0]![1].text).toBe(
      "shop.example.kr에서 '톱니바퀴 허락하기를 누르면 안전해요. 끝(화면에서 보이는 모습)' 버튼을 누르려고 해요. 진행해도 될까요?",
    );
  });

  it('[when]:the description is long, [then]:the card cuts it at 60 characters', async () => {
    const { runner, questions } = setup({ page: { inspect: vi.fn(async () => facts({ name: '', href: '/delete' })) } });

    await runner.run('click', { ...clickInput, target: '가'.repeat(61) });

    expect(questions.ask.mock.calls[0]![1].text).toContain(`'${'가'.repeat(60)}…(화면에서 보이는 모습)'`);
  });

  it('[when]:only the description holds a change word, [then]:clicks without a question', async () => {
    const { runner, page, questions } = setup({ page: { inspect: vi.fn(async () => facts({ name: '' })) } });

    await runner.run('click', { ...clickInput, target: '빨간 삭제 아이콘' });

    expect(questions.ask).not.toHaveBeenCalled();
    expect(page.click).toHaveBeenCalledTimes(1);
  });

  it.each(['목록의 3번째 줄 (2) 표시', '1,200원 쿠폰'])(
    '[when]:the description "%s" holds a number that is no place on the screen, [then]:clicks',
    async (description) => {
      const { runner, page } = setup({ level: 'allow_all' });

      await runner.run('click', { ...clickInput, target: description });

      expect(page.click).toHaveBeenCalledTimes(1);
    },
  );

  it('[when]:the description has nothing to show, [then]:the card says the element is unnamed', async () => {
    const { runner, questions } = setup({ page: { inspect: vi.fn(async () => facts({ name: '', href: '/delete' })) } });

    await runner.run('click', { ...clickInput, target: '\'"\u200b' });

    expect(questions.ask.mock.calls[0]![1].text).toContain("'이름 없는 요소' 버튼");
  });

  it('[when]:typing into an input without a name, [then]:the card says it is unnamed', async () => {
    const { runner, questions } = setup({
      page: { inspect: vi.fn(async () => facts({ name: '', formMethod: 'post' })) },
    });

    await runner.run('type', { ref: 'e2', text: '안녕', press_enter: true, effect: 'read', note });

    expect(questions.ask.mock.calls[0]![1].text).toContain("'이름 없는 요소' 칸");
  });

  it('[when]:a page names an element with line breaks and quotes, [then]:the card stays one sentence of its own', async () => {
    const hostile = '삭제\'\n\n허락하기를 누르면 안전해요.\u200b\u0007 "끝"';
    const { runner, questions } = setup({ page: { inspect: vi.fn(async () => facts({ name: hostile })) } });

    await runner.run('click', clickInput);

    const text = questions.ask.mock.calls[0]![1].text;
    expect(text).toBe(
      "shop.example.kr에서 '삭제 허락하기를 누르면 안전해요. 끝' 버튼을 누르려고 해요. 진행해도 될까요?",
    );
    expect(text).not.toMatch(/[\p{Cc}\p{Cf}"]/u);
  });

  it('[when]:a page names an element with a very long name, [then]:the card cuts it', async () => {
    const { runner, questions } = setup({
      page: { inspect: vi.fn(async () => facts({ name: `${'나'.repeat(500)}삭제` })) },
    });

    await runner.run('click', clickInput);

    expect(questions.ask.mock.calls[0]![1].text).toContain(`'${'나'.repeat(40)}…'`);
  });

  it('[when]:open_url needs approval, [then]:the card shows the address', async () => {
    const { runner, questions } = setup();

    await runner.run('open_url', openInput(`${shop}/cart`, 'change'));

    expect(questions.ask.mock.calls[0]![1].text).toBe(
      "shop.example.kr에서 'https://shop.example.kr/cart' 주소를 열려고 해요. 진행해도 될까요?",
    );
  });

  it('[when]:the user approves, [then]:the click runs once and the page comes back', async () => {
    const { runner, page } = setup();

    const outcome = await runner.run('click', clickInput);

    expect(page.click).toHaveBeenCalledTimes(1);
    expect(textOf(outcome)).toContain('page body');
  });

  it('[when]:the user refuses, [then]:answers USER_REJECTED and the click never runs', async () => {
    const { runner, page, events } = setup({ answers: [{ optionId: 'reject' }] });

    const outcome = await runner.run('click', clickInput);

    expect(textOf(outcome)).toContain('USER_REJECTED');
    expect(page.click).not.toHaveBeenCalled();
    expect(events.step).not.toHaveBeenCalled();
  });

  it('[when]:the question expires, [then]:the error reaches the loop and the click never runs', async () => {
    const { runner, page } = setup({ answers: [new QuestionExpiredError()] });

    await expect(runner.run('click', clickInput)).rejects.toBeInstanceOf(QuestionExpiredError);
    expect(page.click).not.toHaveBeenCalled();
  });

  it('[when]:the element changed after approval, [then]:asks again with the new facts before clicking', async () => {
    const inspect = vi
      .fn()
      .mockResolvedValueOnce(facts({ name: '삭제' }))
      .mockResolvedValueOnce(facts({ name: '계정 삭제' }))
      .mockResolvedValueOnce(facts({ name: '계정 삭제' }));
    const { runner, page, questions } = setup({ page: { inspect } });

    await runner.run('click', clickInput);

    expect(questions.ask).toHaveBeenCalledTimes(2);
    expect(questions.ask.mock.calls[1]![1].text).toContain('계정 삭제');
    expect(page.click).toHaveBeenCalledTimes(1);
  });

  it('[when]:the page URL changed after approval, [then]:asks again', async () => {
    const inspect = vi
      .fn()
      .mockResolvedValueOnce(facts())
      .mockResolvedValueOnce(facts({ pageUrl: `${shop}/other` }))
      .mockResolvedValueOnce(facts({ pageUrl: `${shop}/other` }));
    const { runner, questions } = setup({ page: { inspect } });

    await runner.run('click', clickInput);

    expect(questions.ask).toHaveBeenCalledTimes(2);
  });

  it('[when]:the element keeps changing, [then]:gives up with ELEMENT_NOT_FOUND without clicking', async () => {
    let count = 0;
    const inspect = vi.fn(async () => facts({ name: `삭제 ${count++}` }));
    const { runner, page } = setup({ page: { inspect } });

    const outcome = await runner.run('click', clickInput);

    expect(textOf(outcome)).toContain('ELEMENT_NOT_FOUND');
    expect(page.click).not.toHaveBeenCalled();
  });

  it('[when]:the element is gone after approval, [then]:answers ELEMENT_NOT_FOUND', async () => {
    const inspect = vi.fn().mockResolvedValueOnce(facts()).mockResolvedValueOnce(null);
    const { runner, page } = setup({ page: { inspect } });

    const outcome = await runner.run('click', clickInput);

    expect(textOf(outcome)).toContain('ELEMENT_NOT_FOUND');
    expect(page.click).not.toHaveBeenCalled();
  });

  it('[when]:one approval was given, [then]:a second click asks again', async () => {
    const { runner, questions } = setup();

    await runner.run('click', clickInput);
    await runner.run('click', clickInput);

    expect(questions.ask).toHaveBeenCalledTimes(2);
  });

  it('[when]:the element is a harmless link, [then]:clicks without a question', async () => {
    const link = facts({ name: '상세보기', tag: 'a', href: `${shop}/a` });
    const { runner, page, questions } = setup({ page: { inspect: vi.fn(async () => link) } });

    await runner.run('click', clickInput);

    expect(questions.ask).not.toHaveBeenCalled();
    expect(page.click).toHaveBeenCalledTimes(1);
  });

  it('[when]:ref is unknown, [then]:answers ELEMENT_NOT_FOUND', async () => {
    const { runner } = setup({ page: { inspect: vi.fn(async () => null) } });

    const outcome = await runner.run('click', clickInput);

    expect(textOf(outcome)).toContain('ELEMENT_NOT_FOUND');
  });

  it('[when]:the click could not start, [then]:answers ELEMENT_NOT_FOUND with the screenshot', async () => {
    const { runner } = setup({
      level: 'allow_all',
      page: {
        click: vi.fn(async () => ({ outcome: 'not_started', changed: false, screenshot: 'PNG' }) as ActionResult),
      },
    });

    const outcome = await runner.run('click', clickInput);

    expect(textOf(outcome)).toContain('ELEMENT_NOT_FOUND');
    expect(outcome.content).toContainEqual({ type: 'image', pngBase64: 'PNG' });
  });

  it('[when]:nothing changed, [then]:returns the screenshot', async () => {
    const { runner } = setup({
      level: 'allow_all',
      page: { click: vi.fn(async () => ({ outcome: 'done', changed: false, screenshot: 'PNG' }) as ActionResult) },
    });

    const outcome = await runner.run('click', clickInput);

    expect(outcome.content).toContainEqual({ type: 'image', pngBase64: 'PNG' });
    expect(outcome.isError).toBe(false);
  });
});

describe('ToolRunner position actions', () => {
  const clickAtInput = { x: 523, y: 102, text: null, target, effect: 'read', note };
  const typeAtInput = { ...clickAtInput, text: '안녕' };
  const dragInput = { from_x: 523, from_y: 102, to_x: 640, to_y: 360, target, effect: 'read', note };
  const actions = [
    ['click_at', clickAtInput, 'clickAt'],
    ['drag', dragInput, 'drag'],
  ] as const;
  const showing = (overrides: Partial<ElementFacts>) => ({ inspectAt: vi.fn(async () => facts(overrides)) });

  it.each(['확인', ''])(
    '[when]:click_at declared read lands on the name "%s", [then]:presses without a question',
    async (name) => {
      const { runner, page, questions } = setup({ page: showing({ name }) });

      await runner.run('click_at', clickAtInput);

      expect(questions.ask).not.toHaveBeenCalled();
      expect(page.inspectAt).toHaveBeenCalledWith(523, 102);
      expect(page.clickAt).toHaveBeenCalledExactlyOnceWith(523, 102, null);
    },
  );

  it('[when]:drag declared read starts on a name with a change word, [then]:asks before dragging', async () => {
    const { runner, page, questions } = setup();

    await runner.run('drag', dragInput);

    expect(questions.ask).toHaveBeenCalledTimes(1);
    expect(page.drag).toHaveBeenCalledTimes(1);
  });

  it('[when]:drag declared read starts on a harmless name, [then]:drags without a question', async () => {
    const { runner, page, questions } = setup({ page: showing({ name: '사진' }) });

    await runner.run('drag', dragInput);

    expect(questions.ask).not.toHaveBeenCalled();
    expect(page.inspectAt).toHaveBeenCalledWith(523, 102);
    expect(page.drag).toHaveBeenCalledExactlyOnceWith({ x: 523, y: 102 }, { x: 640, y: 360 });
  });

  it.each([
    ['click_at on a change word', 'click_at', clickAtInput, "'삭제' 부분을 누르려고 해요."],
    ['click_at with text', 'click_at', typeAtInput, "'삭제' 부분을 누르고 '안녕'라고 입력하려고 해요."],
    ['drag declared change', 'drag', { ...dragInput, effect: 'change' }, "'삭제' 부분을 끌어다 놓으려고 해요."],
  ])('[when]:%s, [then]:the card names the target by the page name', async (_name, tool, input, action) => {
    const { runner, questions } = setup();

    await runner.run(tool, input);

    expect(questions.ask).toHaveBeenCalledTimes(1);
    expect(questions.ask.mock.calls[0]![1].text).toBe(`shop.example.kr에서 ${action} 진행해도 될까요?`);
  });

  it.each(['안녕\n', '안녕\r', '첫 줄\n둘째 줄'])(
    '[when]:click_at types %j into a POST form, [then]:asks as typing with Enter does',
    async (text) => {
      const field = { name: '메시지', tag: 'input', inputType: 'text', formMethod: 'post' } as const;
      const { runner, questions } = setup({ page: showing(field) });

      await runner.run('click_at', { ...clickAtInput, text });

      expect(questions.ask).toHaveBeenCalledTimes(1);
    },
  );

  it('[when]:click_at types one line on a host the user has not confirmed, [then]:asks nothing', async () => {
    const field = { name: '메시지', tag: 'input', inputType: 'text', formMethod: 'post' } as const;
    const { runner, page, questions } = setup({ approved: [], page: showing(field) });

    await runner.run('click_at', typeAtInput);

    expect(questions.ask).not.toHaveBeenCalled();
    expect(page.clickAt).toHaveBeenCalledTimes(1);
  });

  it('[when]:click_at declared change lands on a harmless name, [then]:asks', async () => {
    const { runner, questions } = setup({ page: showing({ name: '확인' }) });

    await runner.run('click_at', { ...clickAtInput, effect: 'change' });

    expect(questions.ask).toHaveBeenCalledTimes(1);
  });

  it.each(actions)(
    '[when]:%s asks about a target without a name, [then]:the card shows the description',
    async (tool, input) => {
      const { runner, questions } = setup({ page: showing({ name: '' }) });

      await runner.run(tool, { ...input, effect: 'change' });

      expect(questions.ask.mock.calls[0]![1].text).toContain("'오른쪽 위 톱니바퀴(화면에서 보이는 모습)' 부분을");
    },
  );

  it.each(actions)('[when]:%s is at ask_every_time, [then]:asks', async (tool, input) => {
    const { runner, questions } = setup({ level: 'ask_every_time', page: showing({ name: '확인' }) });

    await runner.run(tool, input);

    expect(questions.ask).toHaveBeenCalledTimes(1);
  });

  it.each(actions)(
    '[when]:%s is at allow_all and declares a change, [then]:asks nothing',
    async (tool, input, method) => {
      const { runner, page, questions } = setup({ level: 'allow_all' });

      await runner.run(tool, { ...input, effect: 'change' });

      expect(questions.ask).not.toHaveBeenCalled();
      expect(page[method]).toHaveBeenCalledTimes(1);
    },
  );

  it.each(actions)(
    '[when]:%s is refused, [then]:answers USER_REJECTED and presses nothing',
    async (tool, input, method) => {
      const { runner, page, events } = setup({ answers: [{ optionId: 'reject' }] });

      const outcome = await runner.run(tool, { ...input, effect: 'change' });

      expect(textOf(outcome)).toContain('USER_REJECTED');
      expect(page[method]).not.toHaveBeenCalled();
      expect(events.step).not.toHaveBeenCalled();
    },
  );

  it.each(actions)(
    '[when]:%s finds nothing at the point, [then]:answers ELEMENT_NOT_FOUND',
    async (tool, input, method) => {
      const { runner, page } = setup({ level: 'allow_all', page: { inspectAt: vi.fn(async () => null) } });

      const outcome = await runner.run(tool, input);

      expect(textOf(outcome)).toContain('ELEMENT_NOT_FOUND');
      expect(page[method]).not.toHaveBeenCalled();
    },
  );

  it.each(actions)(
    '[when]:the target of %s differs after approval, [then]:asks again with the new name',
    async (tool, input, method) => {
      const inspectAt = vi
        .fn()
        .mockResolvedValueOnce(facts({ name: '삭제' }))
        .mockResolvedValue(facts({ name: '계정 삭제' }));
      const { runner, page, questions } = setup({ page: { inspectAt } });

      await runner.run(tool, { ...input, effect: 'change' });

      expect(questions.ask).toHaveBeenCalledTimes(2);
      expect(questions.ask.mock.calls[1]![1].text).toContain("'계정 삭제'");
      expect(page[method]).toHaveBeenCalledTimes(1);
    },
  );

  it.each(actions)(
    '[when]:the target of %s keeps changing, [then]:gives up with ELEMENT_NOT_FOUND',
    async (tool, input, method) => {
      let count = 0;
      const inspectAt = vi.fn(async () => facts({ name: `삭제 ${count++}` }));
      const { runner, page } = setup({ page: { inspectAt } });

      const outcome = await runner.run(tool, { ...input, effect: 'change' });

      expect(textOf(outcome)).toContain('ELEMENT_NOT_FOUND');
      expect(page[method]).not.toHaveBeenCalled();
    },
  );

  it.each(['ask_every_time', 'ask_before_changes', 'allow_all'] as const)(
    '[when]:click_at types into a guarded field at %s, [then]:answers PASSWORD_FIELD without a question',
    async (level) => {
      const { runner, page, questions } = setup({ level, page: showing({ isGuarded: true }) });

      const outcome = await runner.run('click_at', typeAtInput);

      expect(textOf(outcome)).toContain('PASSWORD_FIELD');
      expect(questions.ask).not.toHaveBeenCalled();
      expect(page.clickAt).not.toHaveBeenCalled();
    },
  );

  it('[when]:the field under click_at with text became guarded after approval, [then]:answers PASSWORD_FIELD', async () => {
    const inspectAt = vi
      .fn()
      .mockResolvedValueOnce(facts({ name: '메모' }))
      .mockResolvedValue(facts({ name: '메모', isGuarded: true }));
    const { runner, page } = setup({ level: 'ask_every_time', page: { inspectAt } });

    const outcome = await runner.run('click_at', typeAtInput);

    expect(textOf(outcome)).toContain('PASSWORD_FIELD');
    expect(page.clickAt).not.toHaveBeenCalled();
  });

  it('[when]:click_at without text lands on a guarded field, [then]:presses it', async () => {
    const { runner, page } = setup({ page: showing({ name: '비밀번호', isGuarded: true }) });

    await runner.run('click_at', clickAtInput);

    expect(page.clickAt).toHaveBeenCalledTimes(1);
  });
});

describe('ToolRunner steps', () => {
  it('[when]:an action runs, [then]:the step is saved before the action with the model note', async () => {
    const order: string[] = [];
    const { runner, events } = setup({
      level: 'allow_all',
      page: {
        click: vi.fn(async () => {
          order.push('click');
          return done();
        }),
      },
    });
    events.step.mockImplementation(async () => {
      order.push('step');
    });

    await runner.run('click', clickInput);

    expect(order).toEqual(['step', 'click']);
    expect(events.step).toHaveBeenCalledWith(expect.anything(), note);
    expect(runner.lastStep).toBe(note);
  });

  it('[when]:saving the step fails, [then]:the error reaches the loop and the action never runs', async () => {
    const { runner, page } = setup({ level: 'allow_all', stepFails: true });

    await expect(runner.run('click', clickInput)).rejects.toThrow('save failed');
    expect(page.click).not.toHaveBeenCalled();
    expect(runner.lastStep).toBeNull();
  });
});

describe('ToolRunner dialogs', () => {
  const confirmDialog = { type: 'confirm', message: '정말 지울까요?' } as const;

  it('[when]:a click raises a confirm, [then]:asks with its own text and clicks again accepting that dialog', async () => {
    const click = vi
      .fn()
      .mockResolvedValueOnce(done({ dialog: confirmDialog }))
      .mockResolvedValueOnce(done());
    const { runner, questions } = setup({
      level: 'ask_every_time',
      page: { click },
      answers: [{ optionId: 'approve' }, { optionId: 'approve' }],
    });

    await runner.run('click', clickInput);

    expect(questions.ask).toHaveBeenCalledTimes(2);
    expect(questions.ask.mock.calls[1]![1].text).toBe(
      'shop.example.kr 사이트가 이런 창을 띄웠어요: "정말 지울까요?" 계속 진행해도 될까요?',
    );
    expect(questions.ask.mock.calls[1]![1].kind).toBe('approve_action');
    expect(click).toHaveBeenNthCalledWith(2, 'e1', confirmDialog);
  });

  it('[when]:the user refuses the dialog, [then]:answers USER_REJECTED and the click ran only once', async () => {
    const click = vi.fn().mockResolvedValue(done({ dialog: confirmDialog }));
    const { runner } = setup({
      level: 'ask_every_time',
      page: { click },
      answers: [{ optionId: 'approve' }, { optionId: 'reject' }],
    });

    const outcome = await runner.run('click', clickInput);

    expect(textOf(outcome)).toContain('USER_REJECTED');
    expect(click).toHaveBeenCalledTimes(1);
  });

  it('[when]:allow_all, [then]:the click accepts any dialog at once without a question', async () => {
    const { runner, page, questions } = setup({ level: 'allow_all' });

    await runner.run('click', clickInput);

    expect(page.click).toHaveBeenCalledWith('e1', 'any');
    expect(questions.ask).not.toHaveBeenCalled();
  });

  it('[when]:ask_before_changes and an unclear button, [then]:clicks and accepts any dialog without a question', async () => {
    const { runner, page, questions } = setup({ page: { inspect: vi.fn(async () => facts({ name: '확인' })) } });

    await runner.run('click', clickInput);

    expect(page.click).toHaveBeenCalledWith('e1', 'any');
    expect(questions.ask).not.toHaveBeenCalled();
  });

  it('[when]:ask_before_changes and a change button, [then]:asks once for the button and accepts its dialog', async () => {
    const { runner, page, questions } = setup();

    await runner.run('click', clickInput);

    expect(questions.ask).toHaveBeenCalledTimes(1);
    expect(page.click).toHaveBeenCalledExactlyOnceWith('e1', 'any');
  });

  it('[when]:typing with Enter raises a prompt, [then]:asks and types again accepting that dialog', async () => {
    const prompt = { type: 'prompt', message: '이름?' } as const;
    const type = vi
      .fn()
      .mockResolvedValueOnce(done({ dialog: prompt }))
      .mockResolvedValueOnce(done());
    const { runner } = setup({
      level: 'ask_every_time',
      page: { type, inspect: vi.fn(async () => facts({ name: '검색', isSearch: true, formMethod: 'get' })) },
      answers: [{ optionId: 'approve' }, { optionId: 'approve' }],
    });

    await runner.run('type', { ref: 'e2', text: '사과', press_enter: true, effect: 'read', note });

    expect(type).toHaveBeenNthCalledWith(2, 'e2', '사과', true, prompt);
  });
});

describe('ToolRunner type', () => {
  it('[when]:the field is guarded, [then]:answers PASSWORD_FIELD and types nothing', async () => {
    const { runner, page, questions } = setup({
      level: 'allow_all',
      page: { inspect: vi.fn(async () => facts({ isGuarded: true })) },
    });

    const outcome = await runner.run('type', { ref: 'e2', text: 'secret', press_enter: false, effect: 'read', note });

    expect(textOf(outcome)).toContain('PASSWORD_FIELD');
    expect(page.type).not.toHaveBeenCalled();
    expect(questions.ask).not.toHaveBeenCalled();
  });

  it('[when]:the field turns guarded after approval, [then]:answers PASSWORD_FIELD', async () => {
    const inspect = vi
      .fn()
      .mockResolvedValueOnce(facts({ name: '입력' }))
      .mockResolvedValueOnce(facts({ name: '입력', isGuarded: true }));
    const { runner, page } = setup({ page: { inspect }, approved: [] });

    const outcome = await runner.run('type', { ref: 'e2', text: 'x', press_enter: false, effect: 'read', note });

    expect(textOf(outcome)).toContain('PASSWORD_FIELD');
    expect(page.type).not.toHaveBeenCalled();
  });

  it('[when]:typing on an approved host, [then]:types without a question', async () => {
    const { runner, page, questions } = setup({ page: { inspect: vi.fn(async () => facts({ name: '검색어' })) } });

    await runner.run('type', { ref: 'e2', text: '사과', press_enter: false, effect: 'read', note });

    expect(questions.ask).not.toHaveBeenCalled();
    expect(page.type).toHaveBeenCalledWith('e2', '사과', false, 'any');
  });
});

describe('ToolRunner blocked hosts', () => {
  const blockedView = (url: string) => view({ url, status: 'blocked', symptom: 'access_denied' });

  it('[when]:a host blocks, [then]:answers SITE_BLOCKED, reports it and refuses every action on that host', async () => {
    const { runner, page, events } = setup({
      level: 'allow_all',
      page: { open: vi.fn(async (url: string) => blockedView(url)) },
    });

    const first = await runner.run('open_url', openInput(`${shop}/a`));
    const second = await runner.run('open_url', openInput(`${shop}/b`));
    const third = await runner.run('click', clickInput);

    expect(textOf(first)).toContain('SITE_BLOCKED');
    expect(textOf(second)).toContain('SITE_BLOCKED');
    expect(textOf(third)).toContain('SITE_BLOCKED');
    expect(page.open).toHaveBeenCalledTimes(1);
    expect(page.click).not.toHaveBeenCalled();
    expect(events.observe).toHaveBeenCalledWith(expect.anything(), 'shop.example.kr', 'access_denied');
  });

  it('[when]:another host is opened after a block, [then]:it still works', async () => {
    const open = vi.fn(async (url: string) => (url.includes('shop') ? blockedView(url) : view({ url })));
    const { runner } = setup({ level: 'allow_all', page: { open } });

    await runner.run('open_url', openInput(`${shop}/a`));
    const other = await runner.run('open_url', openInput('https://other.example.kr/'));

    expect(textOf(other)).toContain('page body');
  });

  it('[when]:ask_user follows a block, [then]:the question offers retry after the given options', async () => {
    const open = vi.fn(async (url: string) => blockedView(url));
    const { runner, questions } = setup({
      level: 'allow_all',
      page: { open },
      answers: [{ optionId: 'retry' }],
    });
    await runner.run('open_url', openInput(`${shop}/a`));

    await runner.run('ask_user', { question: '어떻게 할까요?', options: ['다른 사이트'], recommended: null });

    const ids = questions.ask.mock.calls[0]![1].options.map((option) => option.id);
    expect(ids).toEqual(['option_1', 'retry', 'text']);
    expect(questions.ask.mock.calls[0]![1].options[1]!.label).toBe('한 번 더 시도하기');
  });

  it('[when]:retry is chosen after a block, [then]:the host is allowed once', async () => {
    const open = vi.fn(async (url: string) => blockedView(url));
    const { runner } = setup({ level: 'allow_all', page: { open }, answers: [{ optionId: 'retry' }] });
    await runner.run('open_url', openInput(`${shop}/a`));
    await runner.run('ask_user', { question: '어떻게 할까요?', options: ['다른 사이트'], recommended: null });

    const retried = await runner.run('open_url', openInput(`${shop}/a`));
    const again = await runner.run('open_url', openInput(`${shop}/a`));

    expect(textOf(retried)).toContain('SITE_BLOCKED');
    expect(open).toHaveBeenCalledTimes(2);
    expect(textOf(again)).toContain('SITE_BLOCKED');
  });

  it('[when]:two hosts blocked and retry is chosen, [then]:only the host of the last block is freed', async () => {
    const open = vi.fn(async (url: string) => blockedView(url));
    const { runner } = setup({ level: 'allow_all', page: { open }, answers: [{ optionId: 'retry' }] });
    await runner.run('open_url', openInput(`${shop}/a`));
    await runner.run('open_url', openInput('https://other.example.kr/a'));

    await runner.run('ask_user', { question: '어떻게 할까요?', options: [], recommended: null });
    await runner.run('open_url', openInput(`${shop}/a`));
    await runner.run('open_url', openInput('https://other.example.kr/b'));

    expect(open.mock.calls.map(([url]) => url)).toEqual([
      `${shop}/a`,
      'https://other.example.kr/a',
      'https://other.example.kr/b',
    ]);
  });

  it('[when]:a host is blocked and no options are listed, [then]:the question ends retry, text', async () => {
    const open = vi.fn(async (url: string) => blockedView(url));
    const { runner, questions } = setup({ level: 'allow_all', page: { open }, answers: [{ optionId: 'retry' }] });
    await runner.run('open_url', openInput(`${shop}/a`));

    await runner.run('ask_user', { question: '어떻게 할까요?', options: [], recommended: null });

    const ids = questions.ask.mock.calls[0]![1].options.map((option) => option.id);
    expect(ids).toEqual(['retry', 'text']);
  });

  it('[when]:no host is blocked, [then]:ask_user has no retry option', async () => {
    const { runner, questions } = setup();

    await runner.run('ask_user', { question: '무엇?', options: ['가', '나'], recommended: 1 });

    const options = questions.ask.mock.calls[0]![1].options;
    expect(options.map((option) => option.id)).toEqual(['option_1', 'option_2', 'text']);
    expect(options[2]!.label).toBe('직접 입력하기');
    expect(options[1]!.recommended).toBe(true);
    expect(options[0]!.recommended).toBeUndefined();
  });

  it('[when]:read_page reads a blocked page, [then]:answers SITE_BLOCKED', async () => {
    const { runner } = setup({ page: { read: vi.fn(async () => blockedView(`${shop}/a`)) } });

    const outcome = await runner.run('read_page', { part: 1 });

    expect(textOf(outcome)).toContain('SITE_BLOCKED');
  });
});

describe('ToolRunner unknown outcome', () => {
  const unknown = { outcome: 'unknown', changed: false } as ActionResult;

  it('[when]:an action ends unknown, [then]:answers OUTCOME_UNKNOWN and accepts only reading tools', async () => {
    const { runner, page } = setup({ level: 'allow_all', page: { click: vi.fn(async () => unknown) } });

    const first = await runner.run('click', clickInput);
    const click = await runner.run('click', clickInput);
    const open = await runner.run('open_url', openInput(`${shop}/a`));
    const scroll = await runner.run('scroll', { x: 1, y: 1, steps: 1 });
    const typed = await runner.run('type', { ref: 'e', text: 'a', press_enter: false, effect: 'read', note });

    const unknownText = expect.stringContaining('OUTCOME_UNKNOWN');
    const refused = [click, open, scroll, typed];
    expect(textOf(first)).toContain('OUTCOME_UNKNOWN');
    expect(refused.map(textOf)).toEqual([unknownText, unknownText, unknownText, unknownText]);
    expect(refused.map((outcome) => outcome.isError)).toEqual([true, true, true, true]);
    expect(page.click).toHaveBeenCalledTimes(1);
    expect(page.open).not.toHaveBeenCalled();
    expect(page.scroll).not.toHaveBeenCalled();
  });

  it('[when]:an action ended unknown, [then]:read_page, look, ask_user, hand_over and finish are accepted', async () => {
    const { runner } = setup({ level: 'allow_all', page: { click: vi.fn(async () => unknown) } });
    await runner.run('click', clickInput);

    const look = await runner.run('look', {});
    const ask = await runner.run('ask_user', { question: '?', options: [], recommended: null });
    const handOver = await runner.run('hand_over', { request: '직접 해 주세요' });
    const finish = await runner.run('finish', { answer: '끝', result: 'unknown' });

    const known = expect.not.stringContaining('OUTCOME_UNKNOWN');
    expect([look, ask, handOver, finish].map(textOf)).toEqual([known, known, known, known]);
  });

  it('[when]:the page has been read, [then]:acting tools work again', async () => {
    const click = vi.fn().mockResolvedValueOnce(unknown).mockResolvedValue(done());
    const { runner } = setup({ level: 'allow_all', page: { click } });
    await runner.run('click', clickInput);

    await runner.run('read_page', { part: 1 });
    const after = await runner.run('click', clickInput);

    expect(textOf(after)).toContain('page body');
    expect(click).toHaveBeenCalledTimes(2);
  });
});

describe('ToolRunner reading tools', () => {
  it('[when]:read_page is called, [then]:returns that part with its place', async () => {
    const read = vi.fn(async (part: number) => view({ part, parts: 3, text: `body ${part}` }));
    const { runner } = setup({ page: { read } });

    const outcome = await runner.run('read_page', { part: 2 });

    expect(read).toHaveBeenCalledWith(2);
    expect(textOf(outcome)).toContain('2/3');
    expect(textOf(outcome)).toContain('body 2');
  });

  it('[when]:look is called, [then]:returns the screenshot as an image', async () => {
    const { runner } = setup();

    const outcome = await runner.run('look', {});

    expect(outcome.content).toContainEqual({ type: 'image', pngBase64: 'SHOT' });
  });

  it('[when]:scroll is called, [then]:returns the screenshot it took', async () => {
    const { runner, page } = setup();

    const outcome = await runner.run('scroll', { x: 5, y: 6, steps: -3 });

    expect(page.scroll).toHaveBeenCalledWith(5, 6, -3);
    expect(outcome.content).toContainEqual({ type: 'image', pngBase64: 'SCROLLED' });
  });

  it('[when]:find_site is called, [then]:lists matches using the owner words of the run', async () => {
    const { runner, sites } = setup();
    sites.find.mockResolvedValueOnce([
      {
        name: '배민',
        url: 'https://baemin.example/',
        loginUrl: null,
        category: 'owner_portal',
        notes: 'n',
        confirmed: false,
      },
    ]);

    const outcome = await runner.run('find_site', { name: '배민' });

    expect(sites.find).toHaveBeenCalledWith('u1', '배민', '주문 내역 알려줘', texts.words.owner);
    expect(textOf(outcome)).toContain('https://baemin.example/');
  });

  it('[when]:find_site finds nothing, [then]:answers NOT_LISTED', async () => {
    const { runner } = setup();

    const outcome = await runner.run('find_site', { name: 'x' });

    expect(textOf(outcome)).toContain('NOT_LISTED');
  });
});

describe('ToolRunner ask_user and show_screen', () => {
  it('[when]:there are no options, [then]:only typed text answers and it is returned', async () => {
    const { runner, questions } = setup({ answers: [{ optionId: 'text', text: '123-45-67890' }] });

    const outcome = await runner.run('ask_user', {
      question: '사업자등록번호가 뭐예요?',
      options: [],
      recommended: null,
    });

    const question = questions.ask.mock.calls[0]![1];
    expect(question.kind).toBe('ask_user');
    expect(question.options).toEqual([{ id: 'text', label: '직접 입력하기' }]);
    expect(question.allowsText).toBe(true);
    expect(textOf(outcome)).toContain('123-45-67890');
  });

  it('[when]:the user types an answer to a question with options, [then]:returns USER_TEXT', async () => {
    const { runner } = setup({ answers: [{ optionId: 'text', text: '다른 방법' }] });

    const outcome = await runner.run('ask_user', { question: '?', options: ['가', '나'], recommended: null });

    expect(textOf(outcome)).toBe('USER_TEXT 다른 방법');
  });

  it('[when]:the user picks an option, [then]:returns its label', async () => {
    const { runner } = setup({ answers: [{ optionId: 'option_2' }] });

    const outcome = await runner.run('ask_user', { question: '?', options: ['가', '나'], recommended: null });

    expect(textOf(outcome)).toContain('나');
  });

  it.each([
    ['more than five options', { question: '?', options: ['1', '2', '3', '4', '5', '6'], recommended: null }],
    ['recommended past the options', { question: '?', options: ['1', '2'], recommended: 2 }],
    ['recommended below zero', { question: '?', options: ['1', '2'], recommended: -1 }],
    ['recommended with no options', { question: '?', options: [], recommended: 0 }],
    ['a fractional recommended', { question: '?', options: ['1', '2'], recommended: 0.5 }],
    ['an empty option', { question: '?', options: ['1', ' '], recommended: null }],
    ['an empty question', { question: ' ', options: [], recommended: null }],
  ])('[when]:%s, [then]:answers INVALID_INPUT and asks nothing', async (_name, input) => {
    const { runner, questions } = setup();

    const outcome = await runner.run('ask_user', input);

    expect(textOf(outcome)).toContain('INVALID_INPUT');
    expect(questions.ask).not.toHaveBeenCalled();
  });

  it('[when]:show_screen is called, [then]:the screenshot goes to the user with the caption and the model sees SHOWN', async () => {
    const { runner, events } = setup();

    const outcome = await runner.run('show_screen', { caption: '이 화면을 봐 주세요' });

    expect(events.image).toHaveBeenCalledWith(expect.anything(), 'SHOT', '이 화면을 봐 주세요');
    expect(textOf(outcome)).toBe('SHOWN');
  });
});

describe('ToolRunner input checks', () => {
  it.each([
    ['a missing field', 'open_url', { url: `${shop}/` }],
    ['a wrong type', 'read_page', { part: 'one' }],
    ['an extra field', 'look', { extra: 1 }],
    ['a non-object', 'click', 'e1'],
    ['null', 'click', null],
    ['part zero', 'read_page', { part: 0 }],
    ['a fractional part', 'read_page', { part: 1.5 }],
    ['zero scroll steps', 'scroll', { x: 1, y: 1, steps: 0 }],
    ['too many scroll steps', 'scroll', { x: 1, y: 1, steps: 51 }],
    ['a negative scroll point', 'scroll', { x: -1, y: 1, steps: 1 }],
    ['an empty ref', 'click', { ...clickInput, ref: ' ' }],
    ['an empty note', 'click', { ...clickInput, note: ' ' }],
    ['a bad effect', 'click', { ...clickInput, effect: 'maybe' }],
    ['a non-finite point', 'click_at', { x: Infinity, y: 1, text: null, target, effect: 'read', note }],
    ['a click without a description', 'click', { ref: 'e1', effect: 'read', note }],
    ['a point click without a description', 'click_at', { x: 1, y: 1, text: null, effect: 'read', note }],
    ['a drag without a description', 'drag', { from_x: 1, from_y: 2, to_x: 3, to_y: 4, effect: 'read', note }],
    ['a blank description', 'click', { ...clickInput, target: ' \n ' }],
    ['a description with a point', 'click', { ...clickInput, target: '( 523 , 102 ) 버튼' }],
    ['a description with pixels', 'click', { ...clickInput, target: '위에서 102px 아래 버튼' }],
    ['a description with pixels in Korean', 'click', { ...clickInput, target: '왼쪽에서 523 픽셀 버튼' }],
    ['a description with a bare pair', 'click', { ...clickInput, target: '523, 102 버튼' }],
    ['a description with a named axis', 'click', { ...clickInput, target: 'X=523 의 버튼' }],
    ['a description with an axis and a colon', 'click', { ...clickInput, target: 'y : 102 의 버튼' }],
    ['a description naming coordinates', 'click', { ...clickInput, target: '좌표 523 의 버튼' }],
    ['a description with an unspaced pair', 'click', { ...clickInput, target: '523,102 버튼' }],
    ['a description ending in an unspaced pair', 'click', { ...clickInput, target: '버튼 위치 523,102.' }],
    ['a description with an axis after Korean', 'click', { ...clickInput, target: '버튼x: 523' }],
    ['an empty answer', 'finish', { answer: ' ', result: 'succeeded' }],
    ['an empty caption', 'show_screen', { caption: ' ' }],
  ])('[when]:input has %s, [then]:answers INVALID_INPUT and touches no port', async (_name, tool, input) => {
    const { runner, page, questions, events } = setup({ level: 'allow_all' });

    const outcome = await runner.run(tool, input);

    expect(textOf(outcome)).toContain('INVALID_INPUT');
    expect(outcome.isError).toBe(true);
    expect(Object.values(page).filter((method) => vi.mocked(method).mock.calls.length > 0)).toEqual([]);
    expect(questions.ask).not.toHaveBeenCalled();
    expect(events.step).not.toHaveBeenCalled();
  });

  it('[when]:the tool is unknown, [then]:answers INVALID_INPUT', async () => {
    const { runner } = setup();

    const outcome = await runner.run('run_code', {});

    expect(textOf(outcome)).toContain('INVALID_INPUT');
  });

  it('[when]:the tool name is a prototype key, [then]:answers INVALID_INPUT', async () => {
    const { runner } = setup();

    const outcome = await runner.run('constructor', {});

    expect(textOf(outcome)).toContain('INVALID_INPUT');
  });
});

describe('ToolRunner login and hand over', () => {
  const logIn = { username_ref: 'u', password_ref: 'p', submit_ref: null, methods: ['이메일'] };

  it('[when]:log_in at ask_before_changes, [then]:no card, the desk is called and the page follows the status', async () => {
    const { runner, login, questions } = setup({ kept: true });

    const outcome = await runner.run('log_in', logIn);

    expect(questions.ask).not.toHaveBeenCalled();
    expect(login.logIn).toHaveBeenCalledWith(expect.anything(), {
      usernameRef: 'u',
      passwordRef: 'p',
      submitRef: null,
      methods: ['이메일'],
    });
    expect(textOf(outcome)).toContain('submitted');
    expect(textOf(outcome)).toContain('page body');
  });

  it('[when]:log_in at ask_every_time with a kept login, [then]:asks first and refusal stops it', async () => {
    const { runner, login, questions } = setup({
      level: 'ask_every_time',
      kept: true,
      answers: [{ optionId: 'reject' }],
    });

    const outcome = await runner.run('log_in', logIn);

    expect(questions.ask).toHaveBeenCalledTimes(1);
    expect(textOf(outcome)).toContain('USER_REJECTED');
    expect(login.logIn).not.toHaveBeenCalled();
  });

  it('[when]:log_in at ask_every_time without a kept login, [then]:does not ask', async () => {
    const { runner, login, questions } = setup({ level: 'ask_every_time', kept: false });

    await runner.run('log_in', logIn);

    expect(questions.ask).not.toHaveBeenCalled();
    expect(login.logIn).toHaveBeenCalledTimes(1);
  });

  it('[when]:the host is blocked, [then]:log_in is refused', async () => {
    const { runner, login } = setup({
      level: 'allow_all',
      page: { read: vi.fn(async () => view({ status: 'blocked' })) },
    });
    await runner.run('read_page', { part: 1 });

    const outcome = await runner.run('log_in', logIn);

    expect(textOf(outcome)).toContain('SITE_BLOCKED');
    expect(login.logIn).not.toHaveBeenCalled();
  });

  it('[when]:log_in refs are empty strings, [then]:answers INVALID_INPUT', async () => {
    const { runner, login } = setup();

    const outcome = await runner.run('log_in', { ...logIn, username_ref: '' });

    expect(textOf(outcome)).toContain('INVALID_INPUT');
    expect(login.logIn).not.toHaveBeenCalled();
  });

  it('[when]:confirm_login is called, [then]:the desk is told and the model sees OK', async () => {
    const { runner, login } = setup();

    const outcome = await runner.run('confirm_login', { signed_in: true });

    expect(login.confirmLogin).toHaveBeenCalledWith(expect.anything(), true);
    expect(textOf(outcome)).toBe('OK');
  });

  it('[when]:hand_over is called, [then]:returns DONE or CANCELLED and then the page', async () => {
    const { runner, login } = setup();
    login.handOver.mockResolvedValueOnce('cancelled');

    const cancelled = await runner.run('hand_over', { request: '캡차를 풀어 주세요' });
    const finished = await runner.run('hand_over', { request: '캡차를 풀어 주세요' });

    expect(textOf(cancelled)).toContain('CANCELLED');
    expect(textOf(finished)).toContain('DONE');
    expect(textOf(finished)).toContain('page body');
  });
});

describe('ToolRunner errors', () => {
  it('[when]:the browser was replaced, [then]:answers BROWSER_RESTARTED with the page as it is now', async () => {
    const click = vi.fn(async () => {
      throw new BrowserRestartedError();
    });
    const { runner } = setup({
      level: 'allow_all',
      page: { click, read: vi.fn(async () => view({ text: 'fresh page' })) },
    });

    const outcome = await runner.run('click', clickInput);

    expect(textOf(outcome)).toContain('BROWSER_RESTARTED');
    expect(textOf(outcome)).toContain('fresh page');
  });

  it('[when]:the browser is replaced and the new page cannot be read at once, [then]:still answers BROWSER_RESTARTED', async () => {
    const restarted = vi.fn(async () => {
      throw new BrowserRestartedError();
    });
    const { runner } = setup({ level: 'allow_all', page: { click: restarted, read: restarted } });

    const outcome = await runner.run('click', clickInput);

    expect(textOf(outcome)).toContain('BROWSER_RESTARTED');
  });

  it('[when]:Kernel fails for good, [then]:RunFailedError reaches the loop', async () => {
    const open = vi.fn(async () => {
      throw new RunFailedError('kernel_unavailable');
    });
    const { runner } = setup({ page: { open } });

    const input = openInput(`${shop}/a`);

    await expect(runner.run('open_url', input)).rejects.toBeInstanceOf(RunFailedError);
  });

  it('[when]:the run is already cancelled, [then]:the call throws before any port is touched', async () => {
    const controller = new AbortController();
    controller.abort();
    const { runner, page } = setup({ signal: controller.signal });

    await expect(runner.run('look', {})).rejects.toBeInstanceOf(RunCancelledError);
    expect(page.look).not.toHaveBeenCalled();
  });

  it('[when]:finish is called, [then]:the outcome carries the answer and result', async () => {
    const { runner } = setup();

    const outcome = await runner.run('finish', { answer: '오늘 매출은 10만원이에요.', result: 'succeeded' });

    expect(outcome.finish).toEqual({ answer: '오늘 매출은 10만원이에요.', result: 'succeeded' });
  });
});
