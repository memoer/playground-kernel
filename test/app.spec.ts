import { Logger } from '@nestjs/common';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { sql, type Kysely } from 'kysely';
import type { Page } from 'playwright';
import request from 'supertest';
import { BROWSER_DRIVER, type BrowserDriver, type BrowserSession } from '@/adapter/outbound/browser/browser-driver.js';
import type { Database } from '@/adapter/outbound/kysely/schema.js';
import { AppModule } from '@/app.module.js';
import { LOGIN_VAULT, type LoginVault, type VaultItemState } from '@/application/port/outbound/login-vault.port.js';
import {
  MODEL_SESSIONS,
  type ModelInput,
  type ModelReply,
  type ModelSessions,
  type ModelSetup,
} from '@/application/port/outbound/model-session.port.js';
import { TASK_REPORTS } from '@/application/port/outbound/task-report.port.js';
import { RunCancelledError } from '@/application/service/run/run-context.js';
import { AccessKey } from '@/lib/access-key.js';
import { CreateUser } from '../resources/script/create-user.js';
import { SETTINGS, type Settings } from '@/settings.js';
import { openLocalSession } from './__support__/local-browser.js';
import { startTestDatabase } from './__support__/test-database.js';

const PASSWORD = `p"a'ss\\w 비밀 번호&=%+9`;
const LOGIN_PAGE = 'https://login.example.com/login';

function loginForm(extra = ''): string {
  return `<!doctype html><html><head><title>login</title></head><body>${extra}
    <form method="post" action="/session" id="f">
      <input type="text" id="u" name="id" aria-label="아이디">
      <input type="password" id="p" name="pw" aria-label="비밀번호">
      <button type="submit" id="go">로그인</button>
    </form></body></html>`;
}

class LocalDriver implements BrowserDriver {
  public page: Page | null = null;
  public deleteAllCalls = 0;
  private readonly closers: (() => Promise<void>)[] = [];

  public async create(): Promise<BrowserSession> {
    const local = await openLocalSession();
    await local.page.route('https://login.example.com/**', async (route) => {
      const sent = new URLSearchParams(route.request().postData() ?? '').get('pw');
      const path = new URL(route.request().url()).pathname;
      const body =
        path === '/session' ? (sent === PASSWORD ? '<h1>환영합니다</h1>' : loginForm('<p>틀렸어요</p>')) : loginForm();
      await route.fulfill({ contentType: 'text/html; charset=utf-8', body });
    });
    this.page = local.page;
    this.closers.push(local.close);
    return local.session;
  }

  public deleteForUser(): Promise<void> {
    return Promise.resolve();
  }

  public deleteAll(): Promise<void> {
    this.deleteAllCalls += 1;
    return Promise.resolve();
  }

  public deleteProfile(): Promise<void> {
    return Promise.resolve();
  }

  public async closeAll(): Promise<void> {
    await Promise.all(this.closers.splice(0).map((close) => close().catch(() => undefined)));
  }
}

class KernelLikeVault implements LoginVault {
  public readonly hosts = new Set<string>();

  public constructor(private readonly driver: LocalDriver) {}

  public openItem(_userId: string, loginHost: string): Promise<VaultItemState> {
    this.hosts.add(loginHost);
    return Promise.resolve(this.state(false));
  }

  public reopenForm(): Promise<VaultItemState> {
    return Promise.resolve(this.state(false));
  }

  public async waitUntilReady(
    _userId: string,
    _loginHost: string,
    _afterVersion: number | null,
    signal: AbortSignal,
  ): Promise<VaultItemState> {
    await new Promise((resolve) => setTimeout(resolve, 300));
    return this.state(!signal.aborted);
  }

  public async fill(
    _userId: string,
    _loginHost: string,
    target: Parameters<LoginVault['fill']>[2],
  ): Promise<'completed' | 'failed' | 'unknown'> {
    const page = this.driver.page;
    if (!page || page.url() !== target.pageUrl) {
      return 'failed';
    }
    for (const [selector, value] of [
      [target.usernameSelector, 'minsu'],
      [target.passwordSelector, PASSWORD],
    ] as const) {
      const field = selector ? page.locator(selector).first() : null;
      if (field && (await field.count()) > 0) {
        await field.evaluate((element: HTMLInputElement, text: string) => {
          Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(element, text);
          element.dispatchEvent(new Event('input', { bubbles: true }));
        }, value);
      }
    }
    return 'completed';
  }

  public deleteItem(_userId: string, loginHost: string): Promise<void> {
    this.hosts.delete(loginHost);
    return Promise.resolve();
  }

  public listItemHosts(): Promise<string[]> {
    return Promise.resolve([...this.hosts]);
  }

  public deleteVault(): Promise<void> {
    this.hosts.clear();
    return Promise.resolve();
  }

  private state(ready: boolean): VaultItemState {
    const expiresAt = new Date(Date.now() + 600_000).toISOString();
    return { itemId: 'item-1', ready, version: ready ? 2 : 1, form: { url: 'https://kernel.example/form', expiresAt } };
  }
}

type Turn = ModelReply['turn'];

class ScriptedModel implements ModelSessions {
  public readonly seen: string[] = [];
  public calls = 0;
  public script: (input: ModelInput, step: number, signal: AbortSignal) => Promise<Turn> | Turn = () => ({
    kind: 'answer',
    text: '끝',
  });

  public open(setup: ModelSetup): { next: (input: ModelInput, signal: AbortSignal) => Promise<ModelReply> } {
    this.seen.push(JSON.stringify(setup), setup.system);
    let step = 0;
    return {
      next: async (input, signal) => {
        this.calls += 1;
        this.seen.push(JSON.stringify(input), ScriptedModel.textsOf(input));
        const turn = await this.script(input, step, signal);
        step += 1;
        return { turn, inputTokens: 1000, seenUrls: [] };
      },
    };
  }

  public static textsOf(input: ModelInput): string {
    if (input.kind === 'start') {
      return [...input.history.map((exchange) => exchange.text), input.text].join('\n');
    }
    return input.content.map((part) => (part.type === 'text' ? part.text : '(image)')).join('\n');
  }
}

function refOf(text: string, role: string, name: string): string {
  const found = new RegExp(`${role} "${name}"[^\\n]*\\[ref=(\\w+)\\]`).exec(text)?.[1];
  if (!found) {
    throw new Error(`no ${role} "${name}" in:\n${text}`);
  }
  return found;
}

const loginTurns = (input: ModelInput, step: number): Turn => {
  const page = ScriptedModel.textsOf(input);
  switch (step) {
    case 0:
      return {
        kind: 'tool_call',
        toolUseId: 't0',
        name: 'open_url',
        input: { url: LOGIN_PAGE, effect: 'read', note: '로그인 페이지를 열어요' },
      };
    case 1:
      return {
        kind: 'tool_call',
        toolUseId: 't1',
        name: 'log_in',
        input: {
          username_ref: refOf(page, 'textbox', '아이디'),
          password_ref: refOf(page, 'textbox', '비밀번호'),
          submit_ref: refOf(page, 'button', '로그인'),
          methods: [],
        },
      };
    case 2:
      return { kind: 'tool_call', toolUseId: 't2', name: 'confirm_login', input: { signed_in: true } };
    default:
      return {
        kind: 'tool_call',
        toolUseId: 't3',
        name: 'finish',
        input: { answer: '로그인해 두었어요.', result: 'succeeded' },
      };
  }
};

function leakForms(secret: string): Record<string, string> {
  return {
    raw: secret,
    json: JSON.stringify(secret).slice(1, -1),
    urlComponent: encodeURIComponent(secret),
    urlForm: new URLSearchParams({ p: secret }).toString().slice(2),
    base64: Buffer.from(secret).toString('base64'),
  };
}

function findLeaks(haystacks: string[], secret: string): string[] {
  return Object.entries(leakForms(secret))
    .filter(([, form]) => haystacks.some((text) => text.includes(form)))
    .map(([name]) => name);
}

function stringsIn(value: unknown): string[] {
  if (typeof value === 'string') {
    return [value];
  }
  if (Array.isArray(value)) {
    return value.flatMap(stringsIn);
  }
  if (value !== null && typeof value === 'object') {
    return Object.values(value).flatMap(stringsIn);
  }
  return [];
}

async function dumpTables(db: Kysely<Database>): Promise<string[]> {
  const tables = await sql<{ table_name: string }>`
    SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE'`.execute(
    db,
  );
  const lines: string[] = [];
  for (const { table_name: table } of tables.rows) {
    const rows = await sql<{ row: unknown }>`SELECT to_jsonb(t) AS row FROM ${sql.table(table)} t`.execute(db);
    for (const { row } of rows.rows) {
      lines.push(JSON.stringify(row), ...stringsIn(row));
    }
  }
  return lines;
}

describe('the whole server', () => {
  let db: Kysely<Database>;
  let settings: Settings;
  let stopDatabase: () => Promise<void>;
  let driver: LocalDriver;
  let vault: KernelLikeVault;
  let model: ScriptedModel;
  let app: INestApplication | null;
  let logged: string[];
  let key: string;
  let userId: string;

  beforeAll(async () => {
    const started = await startTestDatabase();
    db = started.db;
    stopDatabase = started.stop;
    settings = {
      appEnv: 'staging',
      databaseUrl: started.url,
      kernelApiKey: 'none',
      kernelProjectId: 'none',
      port: 0,
      host: '127.0.0.1',
      anthropicApiKey: undefined,
    };
  }, 90_000);

  afterAll(async () => {
    await stopDatabase();
  });

  beforeEach(async () => {
    await db.deleteFrom('saved_logins').execute();
    await db.deleteFrom('confirmed_sites').execute();
    await db.deleteFrom('conversations').execute();
    await db.deleteFrom('users').execute();
    key = CreateUser.generateAccessKey('staging');
    userId = (
      await db
        .insertInto('users')
        .values({ display_name: '민수', access_key_hash: AccessKey.hash(key), revoked_at: null })
        .returning('id')
        .executeTakeFirstOrThrow()
    ).id;
    driver = new LocalDriver();
    vault = new KernelLikeVault(driver);
    model = new ScriptedModel();
    app = null;
    logged = [];
    for (const level of ['log', 'warn', 'error', 'debug', 'verbose', 'fatal'] as const) {
      vi.spyOn(Logger.prototype, level).mockImplementation((...args: unknown[]) => {
        logged.push(args.map(String).join(' '));
      });
    }
  });

  afterEach(async () => {
    await app?.close().catch(() => undefined);
    await driver.closeAll();
    vi.restoreAllMocks();
  });

  async function start(): Promise<INestApplication> {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(SETTINGS)
      .useValue(settings)
      .overrideProvider(BROWSER_DRIVER)
      .useValue(driver)
      .overrideProvider(LOGIN_VAULT)
      .useValue(vault)
      .overrideProvider(MODEL_SESSIONS)
      .useValue(model)
      .overrideProvider(TASK_REPORTS)
      .useValue({
        createTask: () => Promise.resolve('task-1'),
        reportObservation: () => Promise.resolve(),
        reportResult: () => Promise.resolve(),
        countBrowserEvents: () => Promise.resolve({}),
      })
      .compile();
    const created = moduleRef.createNestApplication();
    try {
      await created.init();
    } catch (error) {
      await created.close().catch(() => undefined);
      throw error;
    }
    app = created;
    return created;
  }

  const api = (method: 'get' | 'post' | 'put' | 'delete', path: string) =>
    request(app!.getHttpServer())[method](path).set('Authorization', `Bearer ${key}`);

  type ApiEvent = { seq: number; type: string; payload: Record<string, unknown> };

  async function eventsOf(conversationId: string): Promise<ApiEvent[]> {
    return (await api('get', `/conversations/${conversationId}/events?after=0`)).body.events as ApiEvent[];
  }

  async function startConversation(text: string): Promise<{ conversationId: string; runId: string }> {
    const conversationId = (await api('post', '/conversations')).body.conversationId as string;
    const sent = await api('post', `/conversations/${conversationId}/messages`).send({
      clientMessageId: crypto.randomUUID(),
      text,
    });
    expect(sent.status).toBe(202);
    return { conversationId, runId: sent.body.runId as string };
  }

  async function answerUntilEnded(conversationId: string): Promise<{ events: ApiEvent[]; asked: string[] }> {
    const choices: Record<string, string> = { approve_action: 'approve', confirm_site: 'yes', save_login: 'keep' };
    const asked: string[] = [];
    const answered = new Set<string>();
    let events: ApiEvent[] = [];
    await vi.waitFor(
      async () => {
        events = await eventsOf(conversationId);
        for (const event of events.filter((candidate) => candidate.type === 'question_asked')) {
          const question = event.payload['question'] as { id: string; kind: string };
          const optionId = choices[question.kind];
          if (optionId && !answered.has(question.id)) {
            answered.add(question.id);
            asked.push(question.kind);
            const response = await api('post', `/conversations/${conversationId}/questions/${question.id}/answer`).send(
              { optionId },
            );
            expect(response.status).toBe(200);
          }
        }
        expect(events.some((event) => event.type === 'run_ended')).toBe(true);
      },
      { timeout: 60_000, interval: 150 },
    );
    return { events, asked };
  }

  it('[when]:a user logs in on a site through the chat, [then]:the login is kept and the password is in no request, log or table', async () => {
    await start();
    model.script = loginTurns;

    const { conversationId } = await startConversation(`${LOGIN_PAGE} 에 로그인해 줘`);
    const { events, asked } = await answerUntilEnded(conversationId);

    expect(events.find((event) => event.type === 'run_ended')?.payload).toMatchObject({
      status: 'completed',
      answer: '로그인해 두었어요.',
    });
    expect(asked).toEqual(['confirm_site', 'save_login']);
    expect(
      await db.selectFrom('saved_logins').select(['login_host', 'status']).where('user_id', '=', userId).execute(),
    ).toEqual([{ login_host: 'login.example.com', status: 'kept' }]);
    expect(model.calls).toBe(4);
    const haystacks = [...model.seen, ...logged, ...(await dumpTables(db)), JSON.stringify(events)];
    expect(findLeaks(haystacks, PASSWORD)).toEqual([]);
    expect(haystacks.length).toBeGreaterThan(20);
  }, 90_000);

  it('[when]:the secret sits in a request, a log line and a table row, [then]:the search finds all five forms of it', async () => {
    await start();
    const { conversationId } = await startConversation('안녕');
    await answerUntilEnded(conversationId);
    expect(findLeaks([...model.seen, ...logged, ...(await dumpTables(db))], PASSWORD)).toEqual([]);

    const forms = leakForms(PASSWORD);
    model.seen.push(forms['raw']!);
    new Logger('planted').log(forms['json']);
    await db
      .insertInto('conversation_events')
      .values({
        conversation_id: conversationId,
        seq: 9999,
        type: 'notice',
        payload: JSON.stringify({ text: forms['urlComponent'], other: forms['urlForm'], more: forms['base64'] }),
      })
      .execute();

    const found = findLeaks([...model.seen, ...logged, ...(await dumpTables(db))], PASSWORD);

    expect(found).toEqual(['raw', 'json', 'urlComponent', 'urlForm', 'base64']);
  }, 90_000);

  it('[when]:the page and the health check are asked for without a key, [then]:they open and carry the security headers', async () => {
    await start();

    const health = await request(app!.getHttpServer()).get('/health');
    const page = await request(app!.getHttpServer()).get('/');
    const script = await request(app!.getHttpServer()).get('/app.js');

    expect(health.status).toBe(200);
    expect(health.body).toEqual({ status: 'ok' });
    expect(page.status).toBe(200);
    expect(page.text).toContain('<title>브라우저 에이전트</title>');
    expect(script.status).toBe(200);
    expect(script.headers['content-type']).toContain('javascript');
    const policy = String(page.headers['content-security-policy']);
    expect(policy).toContain("script-src 'self'");
    expect(policy).toContain("style-src 'self'");
    expect(policy).toContain("img-src 'self' blob:");
    expect(policy).toContain("connect-src 'self'");
    expect(policy).toContain("frame-ancestors 'none'");
    expect(policy).toContain('frame-src https://*.onkernel.com https://*.kernel.sh');
    expect(policy).toContain('https://*.onkernel.com:8443 https://*.kernel.sh:8443');
    expect(page.headers['referrer-policy']).toBe('strict-origin');
    expect(page.headers['x-content-type-options']).toBe('nosniff');
    expect(page.headers['x-powered-by']).toBeUndefined();
  }, 60_000);

  it('[when]:a route is asked for without a key or does not exist, [then]:the contract error body comes back and nothing leaks', async () => {
    await start();

    const noKey = await request(app!.getHttpServer()).get('/me');
    const wrongKey = await request(app!.getHttpServer()).get('/me').set('Authorization', 'Bearer nope');
    const unknown = await api('get', '/no/such/route');
    const brokenJson = await api('post', '/conversations/x/messages').set('Content-Type', 'application/json').send('{');

    expect(noKey.status).toBe(401);
    expect(noKey.body).toMatchObject({ code: 'INVALID_ACCESS_KEY' });
    expect(wrongKey.status).toBe(401);
    expect(unknown.status).toBe(404);
    expect(unknown.body).toEqual({ code: 'NOT_FOUND', message: '찾을 수 없습니다.' });
    expect(brokenJson.status).toBe(400);
    expect(brokenJson.body).toEqual({ code: 'INVALID_REQUEST', message: '요청 내용이 올바르지 않습니다.' });
    expect(JSON.stringify([noKey.body, unknown.body, brokenJson.body])).not.toMatch(/stack|node_modules|at \w+/);
  }, 60_000);

  it('[when]:the schema is behind the code, [then]:the server refuses to start', async () => {
    const kept = await sql<{
      name: string;
      timestamp: string;
    }>`SELECT * FROM kysely_migration WHERE name = '0003-agent-texts'`.execute(db);
    await sql`DELETE FROM kysely_migration WHERE name = '0003-agent-texts'`.execute(db);
    try {
      await expect(start()).rejects.toThrow(/migrat/i);
    } finally {
      for (const row of kept.rows) {
        await sql`INSERT INTO kysely_migration (name, timestamp) VALUES (${row.name}, ${row.timestamp})`.execute(db);
      }
    }
  }, 60_000);

  it('[when]:a killed server left a run and a question open, [then]:the next start ends them and tells the chat', async () => {
    const conversationId = (
      await db
        .insertInto('conversations')
        .values({ user_id: userId, ended_at: null })
        .returning('id')
        .executeTakeFirstOrThrow()
    ).id;
    const runId = (
      await db
        .insertInto('runs')
        .values({
          conversation_id: conversationId,
          user_id: userId,
          client_message_id: 'left',
          user_text: '남은 일',
          answer: null,
          status: 'waiting_for_user',
          result: null,
          failure_code: null,
          site_host: null,
          kernel_task_id: null,
          reported_at: null,
          ended_at: null,
        })
        .returning('id')
        .executeTakeFirstOrThrow()
    ).id;
    const questionId = (
      await db
        .insertInto('questions')
        .values({
          run_id: runId,
          kind: 'ask_user',
          payload: JSON.stringify({}),
          answer: null,
          expires_at: new Date(Date.now() + 600_000),
        })
        .returning('id')
        .executeTakeFirstOrThrow()
    ).id;
    await db
      .insertInto('saved_logins')
      .values({
        user_id: userId,
        login_host: 'half.example.com',
        item_key: 'login.half.example.com',
        item_id: null,
        run_id: runId,
        status: 'collecting',
      })
      .execute();
    vault.hosts.add('orphan.example.com');

    await start();

    expect(await db.selectFrom('runs').select('status').where('id', '=', runId).executeTakeFirst()).toEqual({
      status: 'interrupted',
    });
    expect(await db.selectFrom('questions').select('status').where('id', '=', questionId).executeTakeFirst()).toEqual({
      status: 'expired',
    });
    const events = await eventsOf(conversationId);
    const ended = events.find((event) => event.type === 'run_ended');
    expect(ended?.payload).toMatchObject({ runId, status: 'interrupted', failureCode: 'server_restarted' });
    expect(String(ended?.payload['answer'])).toContain('서버가 다시 시작');
    expect(events.map((event) => event.type)).toContain('question_closed');
    expect(await db.selectFrom('saved_logins').selectAll().execute()).toEqual([]);
    expect([...vault.hosts]).toEqual([]);
    expect(driver.deleteAllCalls).toBe(1);
  }, 60_000);

  it('[when]:the server stops while a run waits on the model, [then]:the run is cancelled and the stop ends within 15 seconds', async () => {
    await start();
    model.script = (_input, _step, signal) =>
      new Promise((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(new RunCancelledError()), { once: true });
      });
    const { conversationId, runId } = await startConversation('오래 걸리는 일');
    await vi.waitFor(() => expect(model.calls).toBe(1), { timeout: 20_000 });

    const startedAt = Date.now();
    await app!.close();

    expect(Date.now() - startedAt).toBeLessThan(15_000);
    expect(await db.selectFrom('runs').select('status').where('id', '=', runId).executeTakeFirst()).toEqual({
      status: 'cancelled',
    });
    expect(driver.deleteAllCalls).toBe(2);
    expect(
      (
        await db
          .selectFrom('conversation_events')
          .select('type')
          .where('conversation_id', '=', conversationId)
          .execute()
      )
        .map((row) => row.type)
        .slice(-1),
    ).toEqual(['run_ended']);
  }, 60_000);
});
