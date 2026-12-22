import { BrowserUnavailableError, type BrowserSession } from '@/adapter/outbound/browser/browser-driver.js';
import { KernelClientFactory } from '@/adapter/outbound/kernel/kernel-client.js';
import { KernelBrowsers } from '@/adapter/outbound/kernel/kernel-browsers.js';
import { KernelProfiles } from '@/adapter/outbound/kernel/kernel-profiles.js';
import { KernelVaults } from '@/adapter/outbound/kernel/kernel-vaults.js';
import { SettingsModule } from '@/settings.js';
import { StubKernel } from '../../../__support__/stub-kernel.js';

const BROWSERS = '/browsers';
const BROWSER = '/browsers/user-u1';
const created = { status: 200, body: { session_id: 'sess-1' } };
const ok = { status: 200, body: {} };
const noContent = { status: 204 };
const notFound = { status: 404, body: { message: 'gone' } };

const EXECUTE = '/browsers/sess-1/playwright/execute';
const CLICK = '/browsers/sess-1/computer/click_mouse';
const COMPUTER = /^\/browsers\/sess-1\/computer\//;
const measured = (x: number, y: number) => ({ status: 200, body: { success: true, result: { x, y } } });

describe('KernelBrowsers', () => {
  const stub = new StubKernel();

  beforeAll(async () => {
    await stub.start();
  });
  afterAll(async () => {
    await stub.stop();
  });

  let driver: KernelBrowsers;

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  beforeEach(() => {
    stub.reset();
    const settings = SettingsModule.read({
      APP_ENV: 'staging',
      DATABASE_URL: 'postgres://unused',
      KERNEL_API_KEY: 'key-1',
      KERNEL_PROJECT_ID: 'project-1',
    });
    const client = KernelClientFactory.create(settings, stub.baseURL);
    driver = new KernelBrowsers(client, settings, new KernelProfiles(client), new KernelVaults(client));
  });

  const scriptCreate = (...createAnswers: Parameters<StubKernel['on']>[2][]): void => {
    stub.on('POST', '/vaults', { status: 200, body: { id: 'vault-1', name: 'user-u1' } });
    stub.on('POST', '/profiles', ok);
    stub.on('DELETE', BROWSER, notFound);
    stub.on('POST', BROWSERS, ...createAnswers);
  };

  const open = async (): Promise<BrowserSession> => {
    scriptCreate(created);
    return driver.create('u1');
  };

  describe('create', () => {
    it('[when]:a browser is created, [then]:sends the exact create body and the project headers', async () => {
      scriptCreate(created);

      const session = await driver.create('u1');

      expect(session.sessionId).toBe('sess-1');
      const request = stub.called('POST', BROWSERS)[0];
      expect(request?.body).toEqual({
        name: 'user-u1',
        profile: { name: 'user-u1', save_changes: true },
        vaults: [{ id: 'vault-1' }],
        challenge_handling: { enabled: true },
        proxy: { mode: 'auto' },
        telemetry: { enabled: true },
        location: { locale: 'ko-KR', timezone: 'Asia/Seoul' },
        viewport: { width: 1280, height: 800 },
        start_url: 'about:blank',
        timeout_seconds: 1200,
        tags: { app: 'browser-agent', env: 'staging' },
      });
      expect(request?.headers['x-kernel-project-id']).toBe('project-1');
      expect(request?.headers.authorization).toBe('Bearer key-1');
    });

    it('[when]:a browser is created, [then]:vault, profile, delete and create run in that order', async () => {
      scriptCreate(created);

      await driver.create('u1');

      expect(stub.requests.map((request) => `${request.method} ${request.path}`)).toEqual([
        'POST /vaults',
        'POST /profiles',
        'DELETE /browsers/user-u1',
        'POST /browsers',
      ]);
    });

    it('[when]:a browser is created, [then]:the vault and the profile are named after the user', async () => {
      scriptCreate(created);

      await driver.create('u1');

      expect(stub.called('POST', '/vaults')[0]?.body).toEqual({ name: 'user-u1' });
      expect(stub.called('POST', '/profiles')[0]?.body).toEqual({ name: 'user-u1' });
    });

    it('[when]:the profile exists already, [then]:the conflict is ignored and the browser is created', async () => {
      stub.on('POST', '/vaults', { status: 200, body: { id: 'vault-1', name: 'user-u1' } });
      stub.on('POST', '/profiles', { status: 409, body: { message: 'exists' } });
      stub.on('DELETE', BROWSER, notFound);
      stub.on('POST', BROWSERS, created);

      const session = await driver.create('u1');

      expect(session.sessionId).toBe('sess-1');
    });

    it('[when]:a browser of the same name is left over, [then]:it is deleted before the create', async () => {
      stub.on('POST', '/vaults', { status: 200, body: { id: 'vault-1', name: 'user-u1' } });
      stub.on('POST', '/profiles', ok);
      stub.on('DELETE', BROWSER, noContent);
      stub.on('POST', BROWSERS, created);

      await driver.create('u1');

      const order = stub.requests.map((request) => `${request.method} ${request.path}`);
      expect(order.indexOf('DELETE /browsers/user-u1')).toBeLessThan(order.indexOf('POST /browsers'));
    });

    it('[when]:the create fails once, [then]:delete and create are repeated once and the second create is sent once', async () => {
      scriptCreate({ status: 500, body: { message: 'boom' } }, created);

      const session = await driver.create('u1');

      expect(session.sessionId).toBe('sess-1');
      expect(stub.called('POST', BROWSERS)).toHaveLength(2);
      expect(stub.called('DELETE', BROWSER)).toHaveLength(2);
    });

    it('[when]:the create fails twice, [then]:kernel_unavailable is thrown after two creates', async () => {
      scriptCreate({ status: 500, body: { message: 'boom' } });

      const error = await driver.create('u1').catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(BrowserUnavailableError);
      expect((error as BrowserUnavailableError).code).toBe('kernel_unavailable');
      expect((error as BrowserUnavailableError).cause).toMatchObject({ status: 500 });
      expect(stub.called('POST', BROWSERS)).toHaveLength(2);
    });

    it('[when]:the concurrency limit answers, [then]:browser_limit is thrown', async () => {
      scriptCreate({ status: 429, body: { message: 'limit' } });

      const error = await driver.create('u1').catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(BrowserUnavailableError);
      expect((error as BrowserUnavailableError).code).toBe('browser_limit');
    });

    it('[when]:the concurrency limit answers, [then]:one create is sent', async () => {
      scriptCreate({ status: 429, body: { message: 'limit' } });

      await expect(driver.create('u1')).rejects.toThrow();

      expect(stub.called('POST', BROWSERS)).toHaveLength(1);
    });

    it.each([
      { status: 403, code: 'kernel_unavailable', requests: 1 },
      { status: 429, code: 'browser_limit', requests: 3 },
    ])(
      '[when]:the vault call answers $status, [then]:$code is thrown and no browser is created',
      async ({ status, code, requests }) => {
        stub.on('POST', '/vaults', { status, body: { message: 'refused' }, headers: { 'retry-after-ms': '1' } });

        const error = await driver.create('u1').catch((caught: unknown) => caught);

        expect(error).toBeInstanceOf(BrowserUnavailableError);
        expect((error as BrowserUnavailableError).code).toBe(code);
        expect(stub.called('POST', '/vaults')).toHaveLength(requests);
        expect(stub.called('POST', BROWSERS)).toHaveLength(0);
      },
    );

    it('[when]:the create fails once, [then]:the vault and the profile are asked for once', async () => {
      scriptCreate({ status: 500, body: { message: 'boom' } }, created);

      await driver.create('u1');

      expect(stub.called('POST', '/vaults')).toHaveLength(1);
      expect(stub.called('POST', '/profiles')).toHaveLength(1);
    });

    it.each(['/vaults', '/profiles'])(
      '[when]:the signal aborts while POST %s is open, [then]:the create ends without a browser',
      async (path) => {
        stub.on('POST', path, 'hang');
        scriptCreate(created);
        const cancel = new AbortController();

        const pending = driver.create('u1', cancel.signal).catch((caught: unknown) => caught);
        await vi.waitFor(() => expect(stub.called('POST', path)).toHaveLength(1));
        cancel.abort();

        expect(await pending).toBeInstanceOf(BrowserUnavailableError);
        expect(stub.called('POST', BROWSERS)).toHaveLength(0);
      },
    );
  });

  describe('session calls', () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    it('[when]:the connection drops on a click, [then]:the click is sent once and the result is connection_lost', async () => {
      stub.on('POST', EXECUTE, measured(0, 87));
      stub.on('POST', CLICK, 'drop', ok);
      const session = await open();

      const result = await session.clickMouse(10, 20);

      expect(result).toEqual({ ok: false, code: 'connection_lost' });
      expect(stub.called('POST', CLICK)).toHaveLength(1);
    });

    it('[when]:a snapshot is repeatable and the connection drops once, [then]:it is sent again and succeeds', async () => {
      stub.on('POST', '/browsers/sess-1/playwright/execute', 'drop', {
        status: 200,
        body: { success: true, result: 'tree' },
      });
      const session = await open();

      const result = await session.execute('return 1', { repeatable: true });

      expect(result).toEqual({ ok: true, value: 'tree' });
      expect(stub.called('POST', '/browsers/sess-1/playwright/execute')).toHaveLength(2);
    });

    it('[when]:code is not repeatable and the connection drops, [then]:it is sent once', async () => {
      stub.on('POST', '/browsers/sess-1/playwright/execute', 'drop', { status: 200, body: { success: true } });
      const session = await open();

      expect(await session.execute('return 1')).toEqual({ ok: false, code: 'connection_lost' });
      expect(stub.called('POST', '/browsers/sess-1/playwright/execute')).toHaveLength(1);
    });

    it('[when]:code is executed, [then]:it is sent with a 30 second limit', async () => {
      stub.on('POST', '/browsers/sess-1/playwright/execute', { status: 200, body: { success: true, result: 1 } });
      const session = await open();

      await session.execute('return 1');

      expect(stub.called('POST', '/browsers/sess-1/playwright/execute')[0]?.body).toEqual({
        code: 'return 1',
        timeout_sec: 30,
      });
    });

    it('[when]:the run is cancelled while code runs, [then]:the request is abandoned at once', async () => {
      stub.on('POST', '/browsers/sess-1/playwright/execute', 'hang');
      const session = await open();
      const cancel = new AbortController();

      const pending = session.execute('return 1', { repeatable: true, signal: cancel.signal });
      await vi.waitFor(() => expect(stub.called('POST', '/browsers/sess-1/playwright/execute')).toHaveLength(1));
      cancel.abort();

      expect(await pending).toEqual({ ok: false, code: 'connection_lost' });
      expect(stub.called('POST', '/browsers/sess-1/playwright/execute')).toHaveLength(1);
    });

    it('[when]:the browser answers 404, [then]:the result is browser_gone', async () => {
      stub.on('POST', '/browsers/sess-1/playwright/execute', notFound);
      const session = await open();

      expect(await session.execute('return 1')).toEqual({ ok: false, code: 'browser_gone' });
    });

    it('[when]:the page code fails, [then]:the result is page_error without the page text', async () => {
      stub.on('POST', '/browsers/sess-1/playwright/execute', {
        status: 200,
        body: { success: false, error: 'locator.fill: value hunter2 rejected', stderr: 'hunter2' },
      });
      const session = await open();

      const result = await session.execute('return 1');

      expect(result).toEqual({ ok: false, code: 'page_error' });
    });

    it('[when]:the page code times out, [then]:the result is page_timeout', async () => {
      stub.on('POST', '/browsers/sess-1/playwright/execute', {
        status: 200,
        body: { success: false, error: 'page.click: Timeout 5000ms exceeded.' },
      });
      const session = await open();

      expect(await session.execute('return 1')).toEqual({ ok: false, code: 'page_timeout' });
    });

    it('[when]:the server fails on a type call, [then]:the result is connection_lost and nothing is retried', async () => {
      stub.on('POST', '/browsers/sess-1/computer/type', { status: 500, body: { message: 'boom' } });
      const session = await open();

      expect(await session.typeText('abc')).toEqual({ ok: false, code: 'connection_lost' });
      expect(stub.called('POST', '/browsers/sess-1/computer/type')).toHaveLength(1);
    });

    it('[when]:the page starts below the screen top, [then]:a click is sent at the screen point', async () => {
      stub.on('POST', EXECUTE, measured(0, 87));
      stub.on('POST', CLICK, noContent);
      const session = await open();

      await session.clickMouse(10, 20);

      expect(stub.called('POST', CLICK)[0]?.body).toEqual({ x: 10, y: 107 });
    });

    it('[when]:the page starts below the screen top, [then]:both ends of a drag move with it', async () => {
      stub.on('POST', EXECUTE, measured(0, 87));
      stub.on('POST', COMPUTER, noContent);
      const session = await open();

      await session.dragMouse({ x: 1, y: 2 }, { x: 3, y: 4 });

      expect(stub.requests.at(-1)?.body).toEqual({
        path: [
          [1, 89],
          [3, 91],
        ],
      });
    });

    it('[when]:the page starts below the screen top, [then]:the scroll point moves and the steps do not', async () => {
      stub.on('POST', EXECUTE, measured(0, 87));
      stub.on('POST', COMPUTER, noContent);
      const session = await open();

      await session.scrollMouse(5, 6, 3);

      expect(stub.requests.at(-1)?.body).toEqual({ x: 5, y: 93, delta_y: 3 });
    });

    it('[when]:the page fills the screen, [then]:drag, scroll and type carry their bodies unchanged', async () => {
      stub.on('POST', EXECUTE, measured(0, 0));
      stub.on('POST', COMPUTER, noContent);
      const session = await open();

      await session.dragMouse({ x: 1, y: 2 }, { x: 3, y: 4 });
      await session.scrollMouse(5, 6, 3);
      await session.typeText('hi');

      expect(stub.called('POST', COMPUTER).map((request) => request.body)).toEqual([
        {
          path: [
            [1, 2],
            [3, 4],
          ],
        },
        { x: 5, y: 6, delta_y: 3 },
        { text: 'hi' },
      ]);
    });

    it('[when]:the window frame has an odd width, [then]:the click is sent at whole numbers', async () => {
      stub.on('POST', EXECUTE, measured(0.5, 87));
      stub.on('POST', CLICK, noContent);
      const session = await open();

      await session.clickMouse(10, 20);

      expect(stub.called('POST', CLICK)[0]?.body).toEqual({ x: 11, y: 107 });
    });

    it('[when]:the offset changes between two clicks, [then]:each click uses the one measured before it', async () => {
      stub.on('POST', EXECUTE, measured(0, 87), measured(0, 123));
      stub.on('POST', CLICK, noContent);
      const session = await open();

      await session.clickMouse(10, 20);
      await session.clickMouse(10, 20);

      expect(stub.called('POST', CLICK).map((request) => request.body)).toEqual([
        { x: 10, y: 107 },
        { x: 10, y: 143 },
      ]);
    });

    it('[when]:the offset is measured, [then]:it is the window position plus the frame around the page', async () => {
      stub.on('POST', EXECUTE, measured(0, 0));
      stub.on('POST', CLICK, noContent);
      const session = await open();
      await session.clickMouse(10, 20);
      const sent = stub.called('POST', EXECUTE)[0]?.body as { code: string };
      vi.stubGlobal('screenX', 3);
      vi.stubGlobal('screenY', 4);
      vi.stubGlobal('outerWidth', 1290);
      vi.stubGlobal('innerWidth', 1280);
      vi.stubGlobal('outerHeight', 887);
      vi.stubGlobal('innerHeight', 800);
      const page = { evaluate: (inPage: () => unknown) => Promise.resolve(inPage()) };
      const AsyncFunction = Object.getPrototypeOf(async () => undefined).constructor as FunctionConstructor;

      const offset: unknown = await new AsyncFunction('page', sent.code)(page);

      expect(offset).toEqual({ x: 8, y: 91 });
    });

    it.each([
      { mouse: 'click', call: (session: BrowserSession) => session.clickMouse(10, 20) },
      { mouse: 'drag', call: (session: BrowserSession) => session.dragMouse({ x: 1, y: 2 }, { x: 3, y: 4 }) },
      { mouse: 'scroll', call: (session: BrowserSession) => session.scrollMouse(5, 6, 3) },
    ])(
      '[when]:measuring fails before a $mouse, [then]:that result is returned and no mouse call is sent',
      async ({ call }) => {
        stub.on('POST', EXECUTE, notFound);
        stub.on('POST', COMPUTER, noContent);
        const session = await open();

        expect(await call(session)).toEqual({ ok: false, code: 'browser_gone' });
        expect(stub.called('POST', COMPUTER)).toHaveLength(0);
      },
    );

    it('[when]:the connection drops once while measuring, [then]:it is measured again and the click is sent', async () => {
      stub.on('POST', EXECUTE, 'drop', measured(0, 87));
      stub.on('POST', CLICK, noContent);
      const session = await open();

      await session.clickMouse(10, 20);

      expect(stub.called('POST', EXECUTE)).toHaveLength(2);
      expect(stub.called('POST', CLICK)[0]?.body).toEqual({ x: 10, y: 107 });
    });

    it('[when]:the run is cancelled while measuring, [then]:the request is abandoned and no click is sent', async () => {
      stub.on('POST', EXECUTE, 'hang');
      stub.on('POST', CLICK, noContent);
      const session = await open();
      const cancel = new AbortController();

      const pending = session.clickMouse(10, 20, cancel.signal);
      await vi.waitFor(() => expect(stub.called('POST', EXECUTE)).toHaveLength(1));
      cancel.abort();

      expect(await pending).toEqual({ ok: false, code: 'connection_lost' });
      expect(stub.called('POST', CLICK)).toHaveLength(0);
    });

    it('[when]:a live view link is asked, [then]:it is a control link of 600 seconds and the other urls are dropped', async () => {
      stub.on('POST', '/browsers/sess-1/live_view', {
        status: 200,
        body: { scope: 'control', url: 'https://live.example/abc', expires_at: '2030-01-01T00:00:00Z' },
      });
      const session = await open();

      const link = await session.liveViewLink();

      expect(link).toEqual({ url: 'https://live.example/abc', expiresAt: '2030-01-01T00:00:00Z' });
      expect(stub.called('POST', '/browsers/sess-1/live_view')[0]?.body).toEqual({
        scope: 'control',
        ttl_seconds: 600,
      });
    });

    it('[when]:a replay is started and stopped, [then]:the replay id is returned and used to stop it', async () => {
      stub.on('POST', '/browsers/sess-1/replays', { status: 200, body: { replay_id: 'r1', replay_view_url: 'u' } });
      stub.on('POST', '/browsers/sess-1/replays/r1/stop', noContent);
      const session = await open();

      const replayId = await session.startReplay();
      await session.stopReplay(replayId);

      expect(replayId).toBe('r1');
      expect(stub.called('POST', '/browsers/sess-1/replays/r1/stop')).toHaveLength(1);
    });

    it('[when]:the deadline has passed, [then]:the replay stop and the delete send no request', async () => {
      const session = await open();

      await expect(session.stopReplay('r1', AbortSignal.abort())).rejects.toThrow();
      await expect(session.delete(AbortSignal.abort())).rejects.toThrow();

      expect(stub.called('POST', '/browsers/sess-1/replays/r1/stop')).toHaveLength(0);
      expect(stub.called('DELETE', '/browsers/sess-1')).toHaveLength(0);
    });

    it('[when]:the session is deleted and gone already, [then]:the 404 is ignored', async () => {
      stub.on('DELETE', '/browsers/sess-1', notFound);
      const session = await open();

      await expect(session.delete()).resolves.toBeUndefined();
    });

    it.each([
      {
        call: 'drag',
        path: '/browsers/sess-1/computer/drag_mouse',
        act: (session: BrowserSession) => session.dragMouse({ x: 1, y: 2 }, { x: 3, y: 4 }),
      },
      {
        call: 'scroll',
        path: '/browsers/sess-1/computer/scroll',
        act: (session: BrowserSession) => session.scrollMouse(5, 6, 3),
      },
    ])(
      '[when]:the connection drops on a $call, [then]:it is sent once and the result is connection_lost',
      async ({ path, act }) => {
        stub.on('POST', EXECUTE, measured(0, 87));
        stub.on('POST', path, 'drop', ok);
        const session = await open();

        const result = await act(session);

        expect(result).toEqual({ ok: false, code: 'connection_lost' });
        expect(stub.called('POST', path)).toHaveLength(1);
      },
    );

    it('[when]:the browser answers 404 to a click, [then]:the result is browser_gone', async () => {
      stub.on('POST', EXECUTE, measured(0, 87));
      stub.on('POST', '/browsers/sess-1/computer/click_mouse', notFound);
      const session = await open();

      expect(await session.clickMouse(10, 20)).toEqual({ ok: false, code: 'browser_gone' });
    });

    it.each([
      {
        call: 'live view call',
        path: '/browsers/sess-1/live_view',
        act: (session: BrowserSession) => session.liveViewLink(),
      },
      {
        call: 'replay start',
        path: '/browsers/sess-1/replays',
        act: (session: BrowserSession) => session.startReplay(),
      },
      {
        call: 'replay stop',
        path: '/browsers/sess-1/replays/r1/stop',
        act: (session: BrowserSession) => session.stopReplay('r1'),
      },
    ])(
      '[when]:the server fails on the $call, [then]:kernel_unavailable is thrown after two retries',
      async ({ path, act }) => {
        const serverError = { status: 500, body: { message: 'boom' }, headers: { 'retry-after-ms': '1' } };
        stub.on('POST', path, serverError);
        const session = await open();

        const error = await act(session).catch((caught: unknown) => caught);

        expect(error).toBeInstanceOf(BrowserUnavailableError);
        expect((error as BrowserUnavailableError).code).toBe('kernel_unavailable');
        expect(stub.called('POST', path)).toHaveLength(3);
      },
    );

    it('[when]:the live view answer has no expiry, [then]:the link expires 600 seconds from now', async () => {
      stub.on('POST', '/browsers/sess-1/live_view', { status: 200, body: { url: 'https://live.example/abc' } });
      const session = await open();
      vi.useFakeTimers({ toFake: ['Date'], now: new Date('2030-01-01T00:00:00Z') });

      const link = await session.liveViewLink();

      expect(link.expiresAt).toBe('2030-01-01T00:10:00.000Z');
    });
  });

  describe('cleanup', () => {
    it('[when]:the cleanup is cancelled while it lists, [then]:the list request is abandoned', async () => {
      stub.on('GET', BROWSERS, 'hang');
      const cancel = new AbortController();

      const pending = driver.deleteAll(cancel.signal).catch((error: unknown) => error);
      await vi.waitFor(() => expect(stub.called('GET', BROWSERS)).toHaveLength(1));
      cancel.abort();

      expect(await pending).toBeInstanceOf(BrowserUnavailableError);
    });

    it('[when]:two deletions are refused, [then]:the error names both as its cause', async () => {
      stub.on('GET', BROWSERS, {
        status: 200,
        body: [
          { session_id: 'a', tags: { app: 'browser-agent', env: 'staging' } },
          { session_id: 'b', tags: { app: 'browser-agent', env: 'staging' } },
        ],
      });
      stub.on('DELETE', /^\/browsers\/[ab]$/, { status: 500, body: { message: 'down' } });

      const error = (await driver.deleteAll().catch((caught: unknown) => caught)) as BrowserUnavailableError;

      expect((error.cause as AggregateError).errors).toHaveLength(2);
    });

    it('[when]:boot cleanup runs, [then]:only browsers with this app and env tag are deleted', async () => {
      stub.on('GET', BROWSERS, {
        status: 200,
        body: [
          { session_id: 'mine', tags: { app: 'browser-agent', env: 'staging' } },
          { session_id: 'other-env', tags: { app: 'browser-agent', env: 'production' } },
          { session_id: 'other-app', tags: { app: 'something', env: 'staging' } },
          { session_id: 'untagged' },
        ],
      });
      stub.on('DELETE', /^\/browsers\//, noContent);

      await driver.deleteAll();

      expect(stub.called('DELETE', /^\/browsers\//).map((request) => request.path)).toEqual(['/browsers/mine']);
    });

    it('[when]:a user browser is deleted and gone already, [then]:the 404 is ignored', async () => {
      stub.on('DELETE', BROWSER, notFound);

      await expect(driver.deleteForUser('u1')).resolves.toBeUndefined();
    });

    it('[when]:a profile is deleted, [then]:the profile user-<id> is removed and a 404 is ignored', async () => {
      stub.on('DELETE', '/profiles/user-u1', notFound);

      await expect(driver.deleteProfile('u1')).resolves.toBeUndefined();
      expect(stub.called('DELETE', '/profiles/user-u1')).toHaveLength(1);
    });

    it('[when]:a delete is refused, [then]:kernel_unavailable is thrown', async () => {
      stub.on('DELETE', BROWSER, { status: 403, body: { message: 'denied' } });

      const error = await driver.deleteForUser('u1').catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(BrowserUnavailableError);
    });
  });
});
