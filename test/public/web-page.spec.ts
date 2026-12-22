import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { readFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { expect as pw } from 'playwright/test';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';

type Option = { id: string; label: string; recommended?: boolean };
type Question = {
  id: string;
  runId: string;
  kind: string;
  text: string;
  options: Option[];
  allowsText: boolean;
  hasLink: boolean;
  expiresAt: string;
};
type ApiEvent = { seq: number; type: string; payload: Record<string, unknown>; createdAt: string };
type RequestBody = { text?: string; optionId?: string; level?: string; clientMessageId?: string };
type Recorded = { method: string; path: string; query: URLSearchParams; body: RequestBody; auth: string | undefined };

class FakeApi {
  public readonly key = 'good-key';
  private readonly requests: Recorded[] = [];
  private events: ApiEvent[] = [];
  public activeRunId: string | null = null;
  private openQuestion: Question | null = null;
  private permissionLevel = 'ask_before_changes';
  public answerDelayMs = 0;
  public refuseAnswer: { status: number; code: string } | null = null;
  public linkUrl = '';
  public otherEvents: ApiEvent[] = [];
  public heldEvents = 0;
  public holdNextEvents: Promise<void> | null = null;
  public failConversation = false;
  public heldConversations = 0;
  public holdNextConversation: Promise<void> | null = null;
  public onMessage: (body: RequestBody) => { status: number; body: object } | undefined = () => undefined;
  private server!: Server;
  private frameServer!: Server;

  public get origin(): string {
    return `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }

  private get frameOrigin(): string {
    return `http://127.0.0.1:${(this.frameServer.address() as AddressInfo).port}`;
  }

  public async start(): Promise<void> {
    this.frameServer = createServer((_req, res) => {
      res.setHeader('content-type', 'text/html');
      res.end('<!doctype html><title>kernel</title><input id="kernel-input"><p>kernel page</p>');
    });
    await new Promise<void>((resolve) => this.frameServer.listen(0, '127.0.0.1', resolve));
    this.linkUrl = `${this.frameOrigin}/live`;
    this.server = createServer((req, res) => void this.handle(req, res));
    await new Promise<void>((resolve) => this.server.listen(0, '127.0.0.1', resolve));
  }

  public async stop(): Promise<void> {
    this.server.closeAllConnections();
    this.frameServer.closeAllConnections();
    await Promise.all([
      new Promise((resolve) => this.server.close(resolve)),
      new Promise((resolve) => this.frameServer.close(resolve)),
    ]);
  }

  public reset(): void {
    this.requests.length = 0;
    this.events = [];
    this.activeRunId = null;
    this.openQuestion = null;
    this.permissionLevel = 'ask_before_changes';
    this.answerDelayMs = 0;
    this.refuseAnswer = null;
    this.otherEvents = [];
    this.heldEvents = 0;
    this.holdNextEvents = null;
    this.failConversation = false;
    this.heldConversations = 0;
    this.holdNextConversation = null;
    this.onMessage = () => undefined;
  }

  public push(type: string, payload: Record<string, unknown>): void {
    this.events.push({ seq: this.events.length + 1, type, payload, createdAt: new Date().toISOString() });
  }

  public pushOther(type: string, payload: Record<string, unknown>): void {
    this.otherEvents.push({ seq: this.otherEvents.length + 1, type, payload, createdAt: new Date().toISOString() });
  }

  public ask(question: Question): void {
    this.openQuestion = question;
    this.activeRunId = 'run-1';
    this.push('question_asked', { question });
  }

  public calls(method: string, pathPattern: RegExp): Recorded[] {
    return this.requests.filter((r) => r.method === method && pathPattern.test(r.path));
  }

  private json(res: ServerResponse, status: number, body?: object): void {
    res.statusCode = status;
    res.setHeader('cache-control', 'no-store');
    if (body === undefined) {
      res.end();
      return;
    }
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify(body));
  }

  private async serveStatic(path: string, res: ServerResponse): Promise<void> {
    const publicDir = join(process.cwd(), 'public');
    const contentTypes: Record<string, string> = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };
    const name = path === '/' ? '/index.html' : path;
    try {
      const file = await readFile(join(publicDir, name));
      res.setHeader('content-type', contentTypes[extname(name)] ?? 'application/octet-stream');
      res.setHeader(
        'content-security-policy',
        `default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' blob:; connect-src 'self'; frame-src ${this.frameOrigin}; base-uri 'none'; form-action 'none'`,
      );
      res.end(file);
    } catch {
      res.statusCode = 404;
      res.end();
    }
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', 'http://x');
    const path = url.pathname;
    const method = req.method ?? 'GET';
    if (method === 'GET' && !path.startsWith('/me') && !path.startsWith('/conversations')) {
      await this.serveStatic(path, res);
      return;
    }
    const body = await FakeApi.readBody(req);
    const auth = req.headers.authorization;
    this.requests.push({ method, path, query: url.searchParams, body, auth });
    if (auth !== `Bearer ${this.key}`) {
      this.json(res, 401, { code: 'INVALID_ACCESS_KEY', message: 'bad key' });
      return;
    }
    await this.route(method, url, body, res);
  }

  private static async readBody(req: IncomingMessage): Promise<RequestBody> {
    const chunks: Buffer[] = [];
    for await (const chunk of req) {
      chunks.push(chunk as Buffer);
    }
    const raw = Buffer.concat(chunks).toString();
    return raw ? JSON.parse(raw) : {};
  }

  private async route(method: string, url: URL, body: RequestBody, res: ServerResponse): Promise<void> {
    const path = url.pathname;
    if (method === 'GET' && path === '/me') {
      this.json(res, 200, { displayName: '테스터', permissionLevel: this.permissionLevel });
    } else if (method === 'PUT' && path === '/me/permission') {
      this.permissionLevel = body.level ?? this.permissionLevel;
      this.json(res, 200, { permissionLevel: this.permissionLevel });
    } else if (method === 'DELETE' && path === '/me/logins') {
      this.json(res, 204);
    } else if (method === 'POST' && path === '/conversations') {
      this.json(res, 201, { conversationId: 'conv-1' });
    } else if (method === 'GET' && path === '/conversations/conv-1') {
      const hold = this.holdNextConversation;
      if (hold) {
        this.holdNextConversation = null;
        this.heldConversations += 1;
        await hold;
      }
      if (this.failConversation) {
        this.json(res, 500, { code: 'INTERNAL', message: 'down' });
        return;
      }
      this.json(res, 200, {
        conversationId: 'conv-1',
        activeRunId: this.activeRunId,
        openQuestion: this.openQuestion,
        lastSeq: this.events.length,
      });
    } else if (method === 'GET' && path === '/conversations/conv-other') {
      this.json(res, 200, { conversationId: 'conv-other', activeRunId: 'run-2', openQuestion: null, lastSeq: 0 });
    } else if (method === 'GET' && path === '/conversations/conv-other/events') {
      const after = Number(url.searchParams.get('after') ?? 0);
      this.json(res, 200, { events: this.otherEvents.filter((e) => e.seq > after) });
    } else if (method === 'GET' && path === '/conversations/conv-1/events') {
      const hold = this.holdNextEvents;
      if (hold) {
        this.holdNextEvents = null;
        this.heldEvents += 1;
        await hold;
      }
      const after = Number(url.searchParams.get('after') ?? 0);
      this.json(res, 200, { events: this.events.filter((e) => e.seq > after).slice(0, 200) });
    } else if (method === 'POST' && path === '/conversations/conv-1/messages') {
      this.postMessage(res, body);
    } else if (method === 'GET' && path.startsWith('/conversations/conv-1/images/')) {
      const png1x1 = Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==',
        'base64',
      );
      res.setHeader('content-type', 'image/png');
      res.setHeader('cache-control', 'no-store');
      res.end(png1x1);
    } else if (method === 'GET' && /\/questions\/[^/]+\/link$/.test(path)) {
      const expiresAt = new Date(Date.now() + 600_000).toISOString();
      this.json(res, 200, { url: this.linkUrl, expiresAt });
    } else if (method === 'POST' && /\/questions\/[^/]+\/answer$/.test(path)) {
      await new Promise((resolve) => setTimeout(resolve, this.answerDelayMs));
      this.answer(res, body);
    } else if (method === 'POST' && /\/runs\/[^/]+\/cancel$/.test(path)) {
      this.json(res, 202);
    } else {
      this.json(res, 404, { code: 'NOT_FOUND', message: 'nope' });
    }
  }

  private postMessage(res: ServerResponse, body: RequestBody): void {
    const override = this.onMessage(body);
    if (override) {
      this.json(res, override.status, override.body);
      return;
    }
    this.activeRunId = 'run-1';
    this.push('user_message', { text: body.text });
    this.push('run_started', { runId: 'run-1' });
    this.json(res, 202, { runId: 'run-1' });
  }

  private answer(res: ServerResponse, body: RequestBody): void {
    if (this.refuseAnswer) {
      this.json(res, this.refuseAnswer.status, { code: this.refuseAnswer.code, message: 'refused' });
      return;
    }
    const question = this.openQuestion;
    if (question) {
      this.push('question_closed', {
        questionId: question.id,
        status: 'answered',
        optionId: body.optionId,
        ...(body.text !== undefined ? { text: body.text } : {}),
      });
      this.openQuestion = null;
    }
    this.json(res, 200, { status: 'answered' });
  }
}

const makeQuestion = (kind: string, options: Option[], extra: Partial<Question> = {}): Question => ({
  id: 'q-1',
  runId: 'run-1',
  kind,
  text: `question for ${kind}`,
  options,
  allowsText: false,
  hasLink: false,
  expiresAt: new Date(Date.now() + 600_000).toISOString(),
  ...extra,
});

const api = new FakeApi();
let browser: Browser;
let context: BrowserContext;
let page: Page;

const openSignedIn = async (resumeConversation = true): Promise<void> => {
  if (resumeConversation) {
    await context.addInitScript(() => {
      if (!sessionStorage.getItem('conversationId')) {
        sessionStorage.setItem('conversationId', 'conv-1');
      }
    });
  }
  await page.goto(api.origin);
  await page.getByLabel('접근 키').fill(api.key);
  await page.getByRole('button', { name: '시작하기' }).click();
  await page.getByRole('log').waitFor();
};

beforeAll(async () => {
  await api.start();
  browser = await chromium.launch();
});

afterAll(async () => {
  await browser.close();
  await api.stop();
}, 30_000);

beforeEach(async () => {
  api.reset();
  context = await browser.newContext({ viewport: { width: 390, height: 800 } });
  page = await context.newPage();
});

afterEach(async () => {
  await context.close();
});

describe('web page', () => {
  it('[when]:the access key is wrong, [then]:shows an error and keeps the key out of storage', async () => {
    await page.goto(api.origin);
    await page.getByLabel('접근 키').fill('wrong-key');
    await page.getByRole('button', { name: '시작하기' }).click();

    await pw(page.getByRole('alert')).toContainText('접근 키가 올바르지 않아요');
    expect(await page.evaluate(() => sessionStorage.length)).toBe(0);
    expect(await page.getByRole('log').count()).toBe(0);
  });

  it('[when]:the access key is right, [then]:keeps it in sessionStorage and shows the chat', async () => {
    await openSignedIn();

    expect(await page.evaluate(() => sessionStorage.getItem('accessKey'))).toBe(api.key);
    expect(await page.evaluate(() => localStorage.length)).toBe(0);
  });

  it('[when]:a message is sent and the run answers, [then]:shows both bubbles and the status line', async () => {
    await openSignedIn(false);
    api.onMessage = (body) => {
      api.activeRunId = 'run-1';
      api.push('user_message', { text: body.text });
      api.push('run_started', { runId: 'run-1' });
      api.push('step', { runId: 'run-1', text: '✓ 로그인 상태를 기억해 둘게요' });
      api.push('run_ended', { runId: 'run-1', status: 'completed', answer: '오늘 매출은 10만원이에요' });
      api.activeRunId = null;
      return { status: 202, body: { runId: 'run-1' } };
    };

    await page.getByLabel('메시지').fill('오늘 매출 알려줘');
    await page.getByRole('button', { name: '보내기' }).click();

    await pw(page.locator('.bubble.user')).toHaveText('오늘 매출 알려줘');
    await pw(page.locator('.status-line')).toHaveText('✓ 로그인 상태를 기억해 둘게요');
    await pw(page.locator('.bubble.agent')).toHaveText('오늘 매출은 10만원이에요');
    expect(api.calls('POST', /^\/conversations$/)).toHaveLength(1);
    const sent = api.calls('POST', /\/messages$/)[0]!;
    expect(sent.body.text).toBe('오늘 매출 알려줘');
    expect(typeof sent.body.clientMessageId).toBe('string');
  });

  it('[when]:an image event arrives, [then]:the image loads inside the chat with its caption', async () => {
    api.push('image', { runId: 'run-1', imageId: 'img-1', caption: '매출 화면' });
    await openSignedIn();

    const image = page.locator('.chat-image img');
    await pw(image).toHaveAttribute('alt', '매출 화면');
    await expect.poll(() => image.evaluate((el: HTMLImageElement) => el.naturalWidth)).toBeGreaterThan(0);
    const fetched = api.calls('GET', /\/images\/img-1$/)[0]!;
    expect(fetched.auth).toBe(`Bearer ${api.key}`);
  });

  it('[when]:markup is in a message, a step and a question, [then]:it is shown as plain text', async () => {
    const hostile = '<img src=x onerror="window.pwned=1"><b>굵게</b>';
    api.push('user_message', { text: hostile });
    api.push('step', { runId: 'run-1', text: hostile });
    api.ask(makeQuestion('ask_user', [{ id: 'option_1', label: hostile }], { text: hostile }));
    await openSignedIn();

    await pw(page.locator('.bubble.user')).toHaveText(hostile);
    await pw(page.locator('.status-line')).toHaveText(hostile);
    expect(await page.locator('#chat img, #chat b').count()).toBe(0);
    expect(await page.evaluate(() => (window as unknown as { pwned?: number }).pwned)).toBeUndefined();
  });

  it('[when]:the page reloads in the middle of a run, [then]:shows the same chat and the same open question', async () => {
    api.push('user_message', { text: '조회해줘' });
    api.push('run_started', { runId: 'run-1' });
    api.push('step', { runId: 'run-1', text: '사이트를 여는 중' });
    api.ask(
      makeQuestion('approve_action', [
        { id: 'approve', label: '허용' },
        { id: 'reject', label: '거절' },
      ]),
    );
    await openSignedIn();
    await page.getByRole('button', { name: /허용/ }).waitFor();
    const before = await page.locator('#chat').innerText();

    await page.reload();
    await page.getByRole('button', { name: /허용/ }).waitFor();

    expect(await page.locator('#chat').innerText()).toBe(before);
    expect(await page.locator('.bubble.user').count()).toBe(1);
    expect(await page.locator('.card.open').count()).toBe(1);
  });

  it('[when]:an answer button is pressed twice fast, [then]:one answer is sent', async () => {
    api.answerDelayMs = 300;
    api.ask(
      makeQuestion('approve_action', [
        { id: 'approve', label: '허용' },
        { id: 'reject', label: '거절' },
      ]),
    );
    await openSignedIn();

    await page.getByRole('button', { name: /허용/ }).dblclick();
    await pw(page.locator('.card.closed')).toBeVisible();

    expect(api.calls('POST', /\/answer$/)).toHaveLength(1);
  });

  it('[when]:the server says a run is active in another conversation, [then]:names that conversation', async () => {
    await openSignedIn();
    api.onMessage = () => ({
      status: 409,
      body: { code: 'RUN_IN_PROGRESS', message: 'busy', activeConversationId: 'conv-other', activeRunId: 'run-9' },
    });

    await page.getByLabel('메시지').fill('안녕');
    await page.getByRole('button', { name: '보내기' }).click();

    await pw(page.getByRole('alert')).toContainText('conv-other');
  });

  it('[when]:a closed question is in the chat, [then]:it stays and shows what was chosen', async () => {
    api.ask(
      makeQuestion('approve_action', [
        { id: 'approve', label: '허용', recommended: true },
        { id: 'reject', label: '거절' },
      ]),
    );
    await openSignedIn();
    await pw(page.getByText('추천')).toBeVisible();

    await page.getByRole('button', { name: /허용/ }).click();

    const card = page.locator('.card.closed');
    await pw(card).toContainText('question for approve_action');
    await pw(card).toContainText('허용');
    expect(await card.getByRole('button').count()).toBe(0);
  });

  it('[when]:no run is active, [then]:stops asking for events', async () => {
    api.push('user_message', { text: 'hi' });
    api.push('run_started', { runId: 'run-1' });
    api.activeRunId = 'run-1';
    await page.clock.install();
    await openSignedIn();
    api.push('run_ended', { runId: 'run-1', status: 'completed', answer: '끝' });
    api.activeRunId = null;
    await page.clock.runFor(1000);
    await pw(page.locator('.bubble.agent')).toHaveText('끝');
    await page.clock.runFor(300);
    const settled = api.calls('GET', /\/events$/).length;

    await page.clock.runFor(2300);
    await page.evaluate(() => fetch('/me'));

    expect(api.calls('GET', /\/events$/).length).toBe(settled);
  });

  it('[when]:a poll of the old conversation answers after a switch, [then]:its events stay out of the new chat', async () => {
    api.push('user_message', { text: '첫 질문' });
    api.push('run_started', { runId: 'run-1' });
    api.ask(makeQuestion('ask_user', [{ id: 'text', label: '직접 입력하기' }], { allowsText: true }));
    api.pushOther('user_message', { text: '다른 대화' });
    await openSignedIn();
    let release!: () => void;
    api.holdNextEvents = new Promise<void>((resolve) => {
      release = resolve;
    });
    await expect.poll(() => api.heldEvents, { timeout: 4000 }).toBe(1);
    api.refuseAnswer = { status: 410, code: 'QUESTION_EXPIRED' };
    api.onMessage = () => ({
      status: 409,
      body: { code: 'RUN_IN_PROGRESS', message: 'busy', activeConversationId: 'conv-other', activeRunId: 'run-2' },
    });
    await page.getByLabel('메시지').fill('안녕');
    await page.getByRole('button', { name: '보내기' }).click();
    await page.getByRole('button', { name: '그 대화로 이동' }).click();
    await pw(page.locator('.bubble.user')).toHaveText('다른 대화');

    api.push('step', { runId: 'run-1', text: '옛 대화 소식 1' });
    api.push('step', { runId: 'run-1', text: '옛 대화 소식 2' });
    api.push('step', { runId: 'run-1', text: '옛 대화 소식 3' });
    release();
    api.pushOther('step', { runId: 'run-2', text: '새 대화 소식' });

    await pw(page.locator('.status-line')).toHaveText('새 대화 소식');
    expect(await page.getByText('옛 대화 소식', { exact: false }).count()).toBe(0);
  }, 15_000);

  it('[when]:a poll never gets an answer, [then]:it gives up and the next poll shows new events', async () => {
    await context.addInitScript(() => {
      const original = AbortSignal.timeout.bind(AbortSignal);
      AbortSignal.timeout = (ms: number) => original(Math.min(ms, 400));
    });
    api.push('user_message', { text: '조회해줘' });
    api.push('run_started', { runId: 'run-1' });
    api.activeRunId = 'run-1';
    await openSignedIn();
    api.holdNextEvents = new Promise<void>(() => undefined);
    await expect.poll(() => api.heldEvents, { timeout: 4000 }).toBe(1);

    api.push('step', { runId: 'run-1', text: '멈춘 뒤에 도착' });

    await pw(page.locator('.status-line')).toHaveText('멈춘 뒤에 도착', { timeout: 6000 });
  }, 15_000);

  describe('question kinds', () => {
    const approve = [
      { id: 'approve', label: '허용' },
      { id: 'reject', label: '거절' },
    ];
    const cases: {
      kind: string;
      options: Option[];
      extra?: Partial<Question>;
      press: string;
      expectId: string;
      text?: string;
    }[] = [
      { kind: 'approve_action', options: approve, press: '허용', expectId: 'approve' },
      {
        kind: 'confirm_site',
        options: [
          { id: 'yes', label: '맞아요' },
          { id: 'no', label: '아니에요' },
        ],
        extra: { allowsText: true },
        press: '아니에요',
        expectId: 'no',
        text: 'https://example.com',
      },
      {
        kind: 'login_method',
        options: [
          { id: 'password', label: '비밀번호로 로그인', recommended: true },
          { id: 'method_1', label: '카카오로 로그인' },
          { id: 'forgot', label: '비밀번호를 잊었어요' },
          { id: 'cancel', label: '그만할래요' },
        ],
        press: '카카오로 로그인',
        expectId: 'method_1',
      },
      {
        kind: 'save_login',
        options: [
          { id: 'keep', label: '기억해 둘게요' },
          { id: 'discard', label: '기억하지 않아요' },
        ],
        press: '기억해 둘게요',
        expectId: 'keep',
      },
    ];

    it.each(cases.filter((c) => c.text === undefined))(
      '[when]:a $kind question is answered, [then]:sends the chosen option',
      async (c) => {
        api.ask(makeQuestion(c.kind, c.options, c.extra));
        await openSignedIn();

        await page.getByRole('button', { name: new RegExp(c.press) }).click();

        await pw(page.locator('.card.closed')).toContainText(c.press);
        const sent = api.calls('POST', /\/answer$/)[0]!;
        expect(sent.path).toBe('/conversations/conv-1/questions/q-1/answer');
        expect(sent.body.optionId).toBe(c.expectId);
        expect(sent.body.text).toBeUndefined();
      },
    );

    it.each(cases.filter((c) => c.text !== undefined))(
      '[when]:a $kind question is answered, [then]:sends the chosen option with the text',
      async (c) => {
        api.ask(makeQuestion(c.kind, c.options, c.extra));
        await openSignedIn();
        await page.getByLabel('직접 입력').fill(c.text!);

        await page.getByRole('button', { name: new RegExp(c.press) }).click();

        await pw(page.locator('.card.closed')).toContainText(c.press);
        const sent = api.calls('POST', /\/answer$/)[0]!;
        expect(sent.path).toBe('/conversations/conv-1/questions/q-1/answer');
        expect(sent.body.optionId).toBe(c.expectId);
        expect(sent.body.text).toBe(c.text);
      },
    );

    describe('with a link', () => {
      const fillLogin = (): void => {
        api.ask(
          makeQuestion(
            'fill_login',
            [
              { id: 'submitted', label: '입력했어요' },
              { id: 'another_way', label: '다른 방법으로 할게요' },
              { id: 'cancel', label: '그만할래요' },
            ],
            { hasLink: true },
          ),
        );
      };

      const useLiveView = (): void => {
        api.ask(
          makeQuestion(
            'use_live_view',
            [
              { id: 'done', label: '다 했어요' },
              { id: 'cancel', label: '그만할래요' },
            ],
            { hasLink: true },
          ),
        );
      };

      it('[when]:a fill_login question is shown, [then]:no link is fetched yet', async () => {
        fillLogin();

        await openSignedIn();
        await page.getByRole('button', { name: /입력했어요/ }).waitFor();

        expect(api.calls('GET', /\/link$/)).toHaveLength(0);
      });

      it('[when]:the login window button is pressed, [then]:fetches the link once and opens a new tab without an opener', async () => {
        fillLogin();
        await openSignedIn();
        await page.getByRole('button', { name: /입력했어요/ }).waitFor();

        const [popup] = await Promise.all([
          context.waitForEvent('page'),
          page.getByRole('button', { name: '로그인 창 열기' }).click(),
        ]);
        await popup.waitForURL(`${api.linkUrl}`);

        expect(api.calls('GET', /\/link$/)).toHaveLength(1);
        expect(await popup.evaluate(() => window.opener)).toBeNull();
      });

      it('[when]:the submitted button is pressed, [then]:the submitted option is sent', async () => {
        fillLogin();
        await openSignedIn();

        await page.getByRole('button', { name: /입력했어요/ }).click();

        await pw(page.locator('.card.closed')).toContainText('입력했어요');
        expect(api.calls('POST', /\/answer$/).at(0)?.body.optionId).toBe('submitted');
      });

      it('[when]:a use_live_view question is shown, [then]:no frame is loaded and no link is fetched', async () => {
        useLiveView();

        await openSignedIn();
        await page.getByRole('button', { name: '화면 열기' }).waitFor();

        expect(api.calls('GET', /\/link$/)).toHaveLength(0);
        expect(await page.locator('iframe').count()).toBe(0);
      });

      it('[when]:the open screen button is pressed, [then]:loads the frame and it takes input', async () => {
        useLiveView();
        await openSignedIn();

        await page.getByRole('button', { name: '화면 열기' }).click();

        const frame = page.locator('iframe');
        await pw(frame).toHaveAttribute('allow', 'autoplay; clipboard-read; clipboard-write');
        await pw(frame).toHaveAttribute('src', api.linkUrl);
        await page.frameLocator('iframe').locator('#kernel-input').fill('typed');
        expect((await frame.boundingBox())!.height).toBeGreaterThan(400);
      });

      it('[when]:the done button is pressed, [then]:the frame is removed and the done option is sent', async () => {
        useLiveView();
        await openSignedIn();
        await page.getByRole('button', { name: '화면 열기' }).click();
        await pw(page.locator('iframe')).toHaveAttribute('src', api.linkUrl);

        await page.getByRole('button', { name: '다 했어요' }).click();

        await pw(page.locator('.card.closed')).toContainText('다 했어요');
        expect(await page.locator('iframe').count()).toBe(0);
        expect(api.calls('POST', /\/answer$/).at(0)?.body.optionId).toBe('done');
      });
    });
  });

  describe('main input', () => {
    const askUser = (options: Option[] = [{ id: 'text', label: '직접 입력하기' }]): void =>
      api.ask(makeQuestion('ask_user', options, { allowsText: true }));
    const typeAndSend = async (text: string): Promise<void> => {
      await page.getByLabel('메시지').fill(text);
      await page.getByRole('button', { name: '보내기' }).click();
    };

    it.each([
      {
        name: 'listed options and the text option',
        options: [
          { id: 'option_1', label: '첫째' },
          { id: 'text', label: '직접 입력하기' },
        ],
      },
      { name: 'only the text option', options: [{ id: 'text', label: '직접 입력하기' }] },
    ])('[when]:an ask_user question with $name is open, [then]:the main input answers it with its text', async (c) => {
      askUser(c.options);
      await openSignedIn();
      await page.getByRole('button', { name: /직접 입력하기/ }).waitFor();

      await typeAndSend('서울이에요');

      await pw(page.locator('.card.closed')).toBeVisible();
      const sent = api.calls('POST', /\/answer$/);
      expect(sent).toHaveLength(1);
      expect(sent[0]!.body).toEqual({ optionId: 'text', text: '서울이에요' });
      expect(api.calls('POST', /\/messages$/)).toHaveLength(0);
    });

    it('[when]:an ask_user question is answered from the main input, [then]:the text is a user bubble right after the closed card', async () => {
      askUser();
      await openSignedIn();

      await typeAndSend('서울이에요');

      await pw(page.locator('.card.closed + .bubble.user')).toHaveText('서울이에요');
      expect(await page.getByLabel('메시지').inputValue()).toBe('');
    });

    it.each([
      { kind: 'approve_action', options: [{ id: 'approve', label: '허용' }], extra: {} },
      { kind: 'confirm_site', options: [{ id: 'yes', label: '맞아요' }], extra: { allowsText: true } },
      { kind: 'login_method', options: [{ id: 'password', label: '비밀번호로 로그인' }], extra: {} },
      { kind: 'fill_login', options: [{ id: 'submitted', label: '입력했어요' }], extra: { hasLink: true } },
      { kind: 'save_login', options: [{ id: 'keep', label: '기억해 둘게요' }], extra: {} },
      { kind: 'use_live_view', options: [{ id: 'done', label: '다 했어요' }], extra: { hasLink: true } },
    ])(
      '[when]:a $kind question is open and text is sent, [then]:nothing is sent and the card hint shows',
      async (c) => {
        api.ask(makeQuestion(c.kind, c.options, c.extra));
        await openSignedIn();
        await page.locator('.card.open').waitFor();

        await typeAndSend('안녕');

        await pw(page.getByText('위 카드에서 골라 주세요.')).toBeVisible();
        expect(await page.getByLabel('메시지').inputValue()).toBe('안녕');
        expect(api.calls('POST', /\/(answer|messages)$/)).toHaveLength(0);
      },
    );

    it('[when]:a run is active with no open question and text is sent, [then]:nothing is sent and the working hint shows', async () => {
      api.push('user_message', { text: '조회해줘' });
      api.push('run_started', { runId: 'run-1' });
      api.activeRunId = 'run-1';
      await openSignedIn();
      await pw(page.getByRole('button', { name: '중단' })).toBeVisible();

      await typeAndSend('안녕');

      await pw(page.getByText('작업 중이에요. 멈추려면 중단을 누르세요.')).toBeVisible();
      expect(await page.getByLabel('메시지').inputValue()).toBe('안녕');
      expect(api.calls('POST', /\/(answer|messages)$/)).toHaveLength(0);
    });

    it('[when]:Enter is pressed with an open ask_user question, [then]:the answer is sent', async () => {
      askUser();
      await openSignedIn();
      await page.locator('.card.open').waitFor();

      await page.getByLabel('메시지').fill('서울');
      await page.getByLabel('메시지').press('Enter');

      await pw(page.locator('.card.closed + .bubble.user')).toHaveText('서울');
      expect(api.calls('POST', /\/answer$/).at(0)?.body).toEqual({ optionId: 'text', text: '서울' });
    });

    it('[when]:Enter is pressed with an open approve_action question, [then]:nothing is sent and the card hint shows', async () => {
      api.ask(makeQuestion('approve_action', [{ id: 'approve', label: '허용' }]));
      await openSignedIn();
      await page.locator('.card.open').waitFor();

      await page.getByLabel('메시지').fill('서울');
      await page.getByLabel('메시지').press('Enter');

      await pw(page.getByText('위 카드에서 골라 주세요.')).toBeVisible();
      expect(api.calls('POST', /\/(answer|messages)$/)).toHaveLength(0);
    });

    it.each([
      { status: 410, code: 'QUESTION_EXPIRED' },
      { status: 404, code: 'NOT_FOUND' },
      { status: 409, code: 'QUESTION_ALREADY_ANSWERED' },
    ])('[when]:the main-input answer is refused with $code, [then]:the same text is sent as a message', async (c) => {
      askUser();
      await openSignedIn();
      await page.locator('.card.open').waitFor();
      api.refuseAnswer = c;

      await typeAndSend('서울이에요');

      await expect.poll(() => api.calls('POST', /\/messages$/).length).toBe(1);
      expect(api.calls('POST', /\/messages$/).at(0)?.body.text).toBe('서울이에요');
      await pw(page.locator('.bubble.user')).toHaveText('서울이에요');
    });

    it('[when]:the main-input answer is refused with another code, [then]:the text stays and no message is sent', async () => {
      askUser();
      await openSignedIn();
      await page.locator('.card.open').waitFor();
      api.refuseAnswer = { status: 400, code: 'INVALID_ANSWER' };

      await typeAndSend('서울이에요');

      await pw(page.getByRole('alert')).toContainText('refused');
      expect(await page.getByLabel('메시지').inputValue()).toBe('서울이에요');
      expect(api.calls('POST', /\/messages$/)).toHaveLength(0);
    });

    it('[when]:an ask_user question is open then answered, [then]:the placeholder follows the input mode', async () => {
      askUser();
      await openSignedIn();
      const input = page.getByLabel('메시지');
      await pw(input).toHaveAttribute('placeholder', '위 질문에 답을 적어 주세요');

      await typeAndSend('서울이에요');

      await pw(input).toHaveAttribute('placeholder', '무엇을 도와드릴까요?');
    });

    it('[when]:the text option of an ask_user card is pressed, [then]:nothing is sent and the main input has focus', async () => {
      askUser();
      await openSignedIn();

      await page.getByRole('button', { name: /직접 입력하기/ }).click();

      await pw(page.getByLabel('메시지')).toBeFocused();
      expect(api.calls('POST', /\/(answer|messages)$/)).toHaveLength(0);
    });

    it('[when]:an ask_user card is open, [then]:the card has no text field of its own', async () => {
      askUser();
      await openSignedIn();
      await page.locator('.card.open').waitFor();

      expect(await page.locator('.card.open input[type="text"]').count()).toBe(0);
    });

    it.each([
      { status: 410, code: 'QUESTION_EXPIRED' },
      { status: 409, code: 'QUESTION_ALREADY_ANSWERED' },
    ])(
      '[when]:a card answer is refused with $code and the run has ended, [then]:the input is back in send mode',
      async (c) => {
        api.push('user_message', { text: '조회해줘' });
        api.push('run_started', { runId: 'run-1' });
        api.ask(makeQuestion('approve_action', [{ id: 'approve', label: '허용' }]));
        await openSignedIn();
        await page.locator('.card.open').waitFor();
        api.refuseAnswer = c;
        api.activeRunId = null;
        api.push('question_closed', { questionId: 'q-1', status: 'expired' });

        await page.getByRole('button', { name: /허용/ }).click();
        await pw(page.getByRole('alert')).toBeVisible();
        await typeAndSend('다음 질문');

        await expect.poll(() => api.calls('POST', /\/messages$/).length).toBe(1);
        expect(await page.getByText('작업 중이에요. 멈추려면 중단을 누르세요.').count()).toBe(0);
      },
    );

    it('[when]:a card answer is refused and the run is gone with the question never closed, [then]:the input is back in send mode', async () => {
      api.push('user_message', { text: '조회해줘' });
      api.push('run_started', { runId: 'run-1' });
      api.ask(makeQuestion('approve_action', [{ id: 'approve', label: '허용' }]));
      await openSignedIn();
      await page.locator('.card.open').waitFor();
      api.refuseAnswer = { status: 410, code: 'QUESTION_EXPIRED' };
      api.activeRunId = null;

      await page.getByRole('button', { name: /허용/ }).click();
      await pw(page.getByRole('alert')).toBeVisible();
      await typeAndSend('다음 질문');

      await expect.poll(() => api.calls('POST', /\/messages$/).length).toBe(1);
    });

    const switchChatDuringSync = async (): Promise<() => void> => {
      api.push('user_message', { text: '조회해줘' });
      api.push('run_started', { runId: 'run-1' });
      askUser([
        { id: 'yes', label: '네' },
        { id: 'text', label: '직접 입력하기' },
      ]);
      api.pushOther('user_message', { text: '다른 대화' });
      await openSignedIn();
      await page.locator('.card.open').waitFor();
      let release!: () => void;
      api.holdNextConversation = new Promise<void>((resolve) => {
        release = resolve;
      });
      api.refuseAnswer = { status: 410, code: 'QUESTION_EXPIRED' };
      api.onMessage = () => ({
        status: 409,
        body: { code: 'RUN_IN_PROGRESS', message: 'busy', activeConversationId: 'conv-other', activeRunId: 'run-2' },
      });
      await page.getByRole('button', { name: /네/ }).click();
      await expect.poll(() => api.heldConversations).toBe(1);
      await typeAndSend('서울이에요');
      await page.getByRole('button', { name: '그 대화로 이동' }).click();
      await pw(page.locator('.bubble.user')).toHaveText('다른 대화');
      await pw(page.getByRole('button', { name: '중단' })).toBeVisible();

      api.activeRunId = null;
      return release;
    };

    it('[when]:a card answer is refused and the chat switches before the conversation reply arrives, [then]:the reply leaves the new chat polling', async () => {
      const release = await switchChatDuringSync();
      release();
      await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 500)));

      await pw(page.getByRole('button', { name: '중단' })).toBeVisible();
    }, 15_000);

    it('[when]:a card answer is refused and the chat switches before the conversation reply arrives, [then]:the new chat shows no notice', async () => {
      const release = await switchChatDuringSync();
      release();
      await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 500)));

      await pw(page.getByRole('alert')).toBeHidden();
    }, 15_000);

    it('[when]:a card answer is refused and the conversation cannot be loaded, [then]:the notice says the server is unreachable', async () => {
      api.ask(makeQuestion('approve_action', [{ id: 'approve', label: '허용' }]));
      await openSignedIn();
      await page.locator('.card.open').waitFor();
      api.refuseAnswer = { status: 410, code: 'QUESTION_EXPIRED' };
      api.failConversation = true;

      await page.getByRole('button', { name: /허용/ }).click();

      await pw(page.getByRole('alert')).toContainText('서버에 연결할 수 없어요');
    });

    it('[when]:a question never closes and the run ends, [then]:the input sends a message', async () => {
      api.push('user_message', { text: '조회해줘' });
      api.push('run_started', { runId: 'run-1' });
      api.ask(makeQuestion('approve_action', [{ id: 'approve', label: '허용' }]));
      await openSignedIn();
      await page.locator('.card.open').waitFor();

      api.push('run_ended', { runId: 'run-1', status: 'completed', answer: '끝' });
      api.activeRunId = null;
      await pw(page.locator('.bubble.agent')).toHaveText('끝', { timeout: 4000 });
      await typeAndSend('다음 질문');

      await expect.poll(() => api.calls('POST', /\/messages$/).length).toBe(1);
    });

    it('[when]:the page reloads after a question that never closed and a run that ended, [then]:the input sends a message', async () => {
      api.push('user_message', { text: '조회해줘' });
      api.push('run_started', { runId: 'run-1' });
      api.ask(makeQuestion('approve_action', [{ id: 'approve', label: '허용' }]));
      api.push('run_ended', { runId: 'run-1', status: 'completed', answer: '끝' });
      api.activeRunId = null;
      await openSignedIn();
      await pw(page.locator('.bubble.agent')).toHaveText('끝');

      await page.reload();
      await pw(page.locator('.bubble.agent')).toHaveText('끝');
      await typeAndSend('다음 질문');

      await expect.poll(() => api.calls('POST', /\/messages$/).length).toBe(1);
    });

    it('[when]:the page reloads with an open ask_user question, [then]:the input is in answer mode', async () => {
      askUser();
      await openSignedIn();
      await page.locator('.card.open').waitFor();

      await page.reload();
      await page.locator('.card.open').waitFor();

      await pw(page.getByLabel('메시지')).toHaveAttribute('placeholder', '위 질문에 답을 적어 주세요');
    });

    it('[when]:the page reloads after a text answer, [then]:the answer still shows as a user bubble after the closed card', async () => {
      askUser();
      await openSignedIn();
      await typeAndSend('서울이에요');
      await pw(page.locator('.card.closed + .bubble.user')).toHaveText('서울이에요');

      await page.reload();

      await pw(page.locator('.card.closed + .bubble.user')).toHaveText('서울이에요');
    });
  });

  describe('working line', () => {
    const lastItem = (): ReturnType<Page['locator']> => page.locator('#chat > :last-child');

    it('[when]:a message is sent, [then]:the working line is the last item', async () => {
      await openSignedIn(false);

      await page.getByLabel('메시지').fill('조회해줘');
      await page.getByRole('button', { name: '보내기' }).click();

      await pw(lastItem()).toHaveText('작업 중…');
      await pw(lastItem()).toHaveAttribute('role', 'status');
    });

    it('[when]:a step arrives, [then]:the working line shows its text and stays last', async () => {
      await openSignedIn(false);
      await page.getByLabel('메시지').fill('조회해줘');
      await page.getByRole('button', { name: '보내기' }).click();
      await pw(lastItem()).toHaveText('작업 중…');

      api.push('step', { runId: 'run-1', text: '사이트를 여는 중' });

      await pw(lastItem()).toHaveText('사이트를 여는 중', { timeout: 4000 });
      await pw(lastItem()).toHaveAttribute('role', 'status');
    });

    it('[when]:a question is asked, [then]:the working line is gone', async () => {
      await openSignedIn(false);
      await page.getByLabel('메시지').fill('조회해줘');
      await page.getByRole('button', { name: '보내기' }).click();
      await pw(lastItem()).toHaveText('작업 중…');

      api.ask(makeQuestion('approve_action', [{ id: 'approve', label: '허용' }]));

      await page.locator('.card.open').waitFor({ timeout: 4000 });
      expect(await page.locator('#chat [role="status"]').count()).toBe(0);
    });

    it('[when]:the question is answered while the run goes on, [then]:the working line returns', async () => {
      api.push('user_message', { text: '조회해줘' });
      api.push('run_started', { runId: 'run-1' });
      api.ask(makeQuestion('approve_action', [{ id: 'approve', label: '허용' }]));
      await openSignedIn();
      await page.locator('.card.open').waitFor();

      await page.getByRole('button', { name: /허용/ }).click();

      await pw(lastItem()).toHaveText('작업 중…');
    });

    it('[when]:the run ends, [then]:the working line is gone', async () => {
      await openSignedIn(false);
      await page.getByLabel('메시지').fill('조회해줘');
      await page.getByRole('button', { name: '보내기' }).click();
      await pw(lastItem()).toHaveText('작업 중…');

      api.push('run_ended', { runId: 'run-1', status: 'completed', answer: '끝' });
      api.activeRunId = null;

      await pw(page.locator('.bubble.agent')).toHaveText('끝', { timeout: 4000 });
      expect(await page.locator('#chat [role="status"]').count()).toBe(0);
    });

    it('[when]:the page reloads in the middle of a run, [then]:the working line shows', async () => {
      api.push('user_message', { text: '조회해줘' });
      api.push('run_started', { runId: 'run-1' });
      api.activeRunId = 'run-1';

      await openSignedIn();

      await pw(lastItem()).toHaveText('작업 중…');
    });
  });

  describe('settings', () => {
    it('[when]:allow_all is chosen, [then]:warns and sends nothing yet', async () => {
      await openSignedIn();
      await page.getByText('설정').click();

      await page.getByLabel('권한').selectOption('allow_all');

      await pw(
        page.getByText('결제와 삭제도 묻지 않고 진행합니다. 속임수가 있는 페이지를 만나면 위험할 수 있어요.'),
      ).toBeVisible();
      expect(api.calls('PUT', /permission/)).toHaveLength(0);
    });

    it('[when]:allow_all is confirmed, [then]:saves the level once', async () => {
      await openSignedIn();
      await page.getByText('설정').click();
      await page.getByLabel('권한').selectOption('allow_all');

      await page.getByRole('button', { name: '그래도 진행' }).click();

      await expect.poll(() => api.calls('PUT', /permission/).length).toBe(1);
      expect(api.calls('PUT', /permission/)[0]!.body).toEqual({ level: 'allow_all' });
    });

    it('[when]:a stricter level is chosen, [then]:saves at once without a warning', async () => {
      await openSignedIn();
      await page.getByText('설정').click();

      await page.getByLabel('권한').selectOption('ask_every_time');

      await expect.poll(() => api.calls('PUT', /permission/).length).toBe(1);
      expect(await page.getByText('속임수가 있는 페이지').count()).toBe(0);
    });

    it('[when]:the settings are open, [then]:says site sessions stay valid', async () => {
      await openSignedIn();

      await page.getByText('설정').click();

      await pw(page.getByText('각 사이트에 로그인된 세션은 그대로 유효해요')).toBeVisible();
    });

    it('[when]:the delete button is pressed, [then]:nothing is deleted before the confirmation', async () => {
      await openSignedIn();
      await page.getByText('설정').click();

      await page.getByRole('button', { name: '저장된 로그인 삭제' }).click();

      await pw(page.getByRole('button', { name: '삭제하기' })).toBeVisible();
      expect(api.calls('DELETE', /logins/)).toHaveLength(0);
    });

    it('[when]:the deletion is confirmed, [then]:the saved logins are deleted once', async () => {
      await openSignedIn();
      await page.getByText('설정').click();
      await page.getByRole('button', { name: '저장된 로그인 삭제' }).click();

      await page.getByRole('button', { name: '삭제하기' }).click();

      await expect.poll(() => api.calls('DELETE', /logins/).length).toBe(1);
    });
  });
});
