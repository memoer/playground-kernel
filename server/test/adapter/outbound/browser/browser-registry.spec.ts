import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Logger } from '@nestjs/common';
import {
  BrowserUnavailableError,
  type BrowserDriver,
  type BrowserSession,
  type CodeResult,
} from '@/adapter/outbound/browser/browser-driver.js';
import { BrowserRegistry } from '@/adapter/outbound/browser/browser-registry.js';
import { SecretOnPageError } from '@/application/port/outbound/secret-on-page-error.js';
import { BrowserRestartedError } from '@/application/port/outbound/browser-restarted-error.js';
import { RunCancelledError } from '@/application/service/run/run-cancelled-error.js';
import { RunFailedError } from '@/application/service/run/run-failed-error.js';
import type { RunContext } from '@/application/service/run/run-context.js';
import type { Settings } from '@/settings.js';
import { openLocalSession } from '../../../__support__/local-browser.js';
import { unusedTexts } from '../../../__support__/agent-texts.js';

class FakeSession implements BrowserSession {
  public readonly sessionId: string;
  public lost = false;
  public closed = false;
  public deletes = 0;
  public replaysStarted = 0;
  public replaysStopped: string[] = [];
  public failDelete = false;
  public failReplay = false;
  public executeHangs = false;
  public stopSignal: AbortSignal | undefined;
  public deleteSignal: AbortSignal | undefined;

  public constructor(
    private readonly inner: BrowserSession,
    private readonly closeLocal: () => Promise<void>,
    number: number,
  ) {
    this.sessionId = `session-${number}`;
  }

  public execute(code: string, options?: { repeatable?: boolean; signal?: AbortSignal }): Promise<CodeResult> {
    if (this.executeHangs) {
      return new Promise((resolve) => {
        options?.signal?.addEventListener('abort', () => resolve({ ok: false, code: 'connection_lost' }));
      });
    }
    return this.whenAlive(() => this.inner.execute(code, options));
  }

  public clickMouse(x: number, y: number): Promise<CodeResult> {
    return this.whenAlive(() => this.inner.clickMouse(x, y));
  }

  public dragMouse(from: { x: number; y: number }, to: { x: number; y: number }): Promise<CodeResult> {
    return this.whenAlive(() => this.inner.dragMouse(from, to));
  }

  public scrollMouse(x: number, y: number, steps: number): Promise<CodeResult> {
    return this.whenAlive(() => this.inner.scrollMouse(x, y, steps));
  }

  public typeText(text: string): Promise<CodeResult> {
    return this.inner.typeText(text);
  }

  public liveViewLink(): Promise<{ url: string; expiresAt: string }> {
    return Promise.resolve({ url: 'https://live.example/x', expiresAt: '2026-12-21T00:00:00Z' });
  }

  public startReplay(): Promise<string> {
    if (this.failReplay) {
      return Promise.reject(new BrowserUnavailableError('kernel_unavailable'));
    }
    this.replaysStarted += 1;
    return Promise.resolve(`replay-${this.sessionId}-${this.replaysStarted}`);
  }

  public stopReplay(replayId: string, signal?: AbortSignal): Promise<void> {
    this.stopSignal = signal;
    this.replaysStopped.push(replayId);
    return Promise.resolve();
  }

  public async delete(signal?: AbortSignal): Promise<void> {
    this.deleteSignal = signal;
    this.deletes += 1;
    if (this.failDelete) {
      throw new BrowserUnavailableError('kernel_unavailable');
    }
    await this.close();
  }

  public async close(): Promise<void> {
    this.closed = true;
    await this.closeLocal();
  }

  private whenAlive(action: () => Promise<CodeResult>): Promise<CodeResult> {
    return this.lost ? Promise.resolve({ ok: false, code: 'browser_gone' }) : action();
  }
}

class FakeDriver implements BrowserDriver {
  public readonly sessions: FakeSession[] = [];
  public readonly calls: string[] = [];
  public failCreate: BrowserUnavailableError | null = null;
  public deleteAllHangs = false;
  public createHangs = false;
  public deleteAllSignal: AbortSignal | undefined;

  public async create(userId: string, signal?: AbortSignal): Promise<BrowserSession> {
    this.calls.push(`create:${userId}`);
    if (this.createHangs) {
      await new Promise<void>((resolve) => signal?.addEventListener('abort', () => resolve()));
      throw new BrowserUnavailableError('kernel_unavailable');
    }
    if (this.failCreate) {
      throw this.failCreate;
    }
    const local = await openLocalSession();
    const session = new FakeSession(local.session, local.close, this.sessions.length + 1);
    this.sessions.push(session);
    return session;
  }

  public deleteForUser(userId: string): Promise<void> {
    this.calls.push(`deleteForUser:${userId}`);
    return Promise.resolve();
  }

  public deleteAll(signal?: AbortSignal): Promise<void> {
    this.calls.push('deleteAll');
    this.deleteAllSignal = signal;
    if (!this.deleteAllHangs) {
      return Promise.resolve();
    }
    return new Promise<void>((_resolve, reject) => {
      signal?.addEventListener('abort', () => reject(new Error('aborted')));
    });
  }

  public deleteProfile(userId: string): Promise<void> {
    this.calls.push(`deleteProfile:${userId}`);
    return Promise.resolve();
  }

  public async closeAll(): Promise<void> {
    const open = this.sessions.filter((session) => !session.closed);
    await Promise.all(open.map((session) => session.close()));
  }
}

describe('BrowserRegistry', () => {
  let server: Server;
  let origin: string;
  let driver: FakeDriver;
  beforeAll(async () => {
    server = createServer((_request, response) => {
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      response.end('<!doctype html><title>t</title><p>hello</p>');
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(() => {
    server.close();
  });

  beforeEach(() => {
    driver = new FakeDriver();
  });

  afterEach(async () => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    await driver.closeAll();
  });

  let runNumber = 0;

  const settings = (appEnv: 'staging' | 'production'): Settings => ({ appEnv }) as Settings;

  const registryFor = (appEnv: 'staging' | 'production' = 'staging'): BrowserRegistry =>
    new BrowserRegistry(driver, settings(appEnv));

  const runOf = (conversationId = 'c1', userId = 'u1', signal = new AbortController().signal): RunContext => {
    runNumber += 1;
    return {
      runId: `r${runNumber}`,
      conversationId,
      userId,
      permissionLevel: 'allow_all',
      userText: '',
      today: '2026-12-21',
      history: [],
      signal,
      texts: unusedTexts,
    };
  };

  it('[when]:a run opens no page, [then]:no browser is created and no summary exists', async () => {
    const registry = registryFor();
    const run = runOf();
    registry.forRun(run);

    await registry.endRun(run.runId, true);

    expect(driver.calls).toEqual([]);
    expect(registry.summary(run.runId)).toBeNull();
    expect(registry.activeFor(run.runId)).toBeNull();
  });

  it('[when]:the next run of the same conversation follows a completed run, [then]:the same browser serves it', async () => {
    const registry = registryFor();
    const first = runOf();
    await registry.forRun(first).open(origin);
    await registry.endRun(first.runId, true);
    const second = runOf();

    await registry.forRun(second).open(origin);

    expect(driver.sessions).toHaveLength(1);
    expect(driver.sessions[0]?.deletes).toBe(0);
    expect(registry.summary(second.runId)?.sessionId).toBe('session-1');
  });

  it('[when]:a run ends failed, [then]:its browser is deleted and the next run gets a new one', async () => {
    const registry = registryFor();
    const first = runOf();
    await registry.forRun(first).open(origin);
    await registry.endRun(first.runId, false);
    const second = runOf();

    await registry.forRun(second).open(origin);

    expect(driver.sessions[0]?.deletes).toBe(1);
    expect(driver.sessions).toHaveLength(2);
  });

  it('[when]:a run ends with a deadline signal, [then]:the replay stop and the browser delete get that signal', async () => {
    const registry = registryFor();
    const run = runOf();
    await registry.forRun(run).open(origin);
    const deadline = new AbortController();

    await registry.endRun(run.runId, false, deadline.signal);

    expect(driver.sessions[0]?.stopSignal).toBe(deadline.signal);
    expect(driver.sessions[0]?.deleteSignal).toBe(deadline.signal);
  });

  it('[when]:the deadline has passed before the browser delete, [then]:endRun fails and the delete is not sent', async () => {
    const registry = registryFor();
    const run = runOf();
    await registry.forRun(run).open(origin);

    await expect(registry.endRun(run.runId, false, AbortSignal.abort())).rejects.toThrow();

    expect(driver.sessions[0]?.deletes).toBe(0);
  });

  it('[when]:a second conversation of the user needs a browser, [then]:the first conversation browser is deleted', async () => {
    const registry = registryFor();
    const first = runOf('c1');
    await registry.forRun(first).open(origin);
    await registry.endRun(first.runId, true);
    const second = runOf('c2');

    await registry.forRun(second).open(origin);

    expect(driver.sessions[0]?.deletes).toBe(1);
    expect(driver.sessions).toHaveLength(2);
  });

  it('[when]:two users each open a page, [then]:each keeps their own browser', async () => {
    const registry = registryFor();
    await registry.forRun(runOf('c1', 'u1')).open(origin);

    await registry.forRun(runOf('c2', 'u2')).open(origin);

    expect(driver.sessions).toHaveLength(2);
    expect(driver.sessions[0]?.deletes).toBe(0);
  });

  it('[when]:a conversation is deleted, [then]:its browser is deleted', async () => {
    const registry = registryFor();
    const run = runOf('c1');
    await registry.forRun(run).open(origin);
    await registry.endRun(run.runId, true);

    await registry.endConversation('c1');

    expect(driver.sessions[0]?.deletes).toBe(1);
  });

  it('[when]:the browser is lost, [then]:the lost action raises BrowserRestartedError', async () => {
    const registry = registryFor();
    const page = registry.forRun(runOf());
    await page.open(origin);
    driver.sessions[0]!.lost = true;

    await expect(page.read(1)).rejects.toBeInstanceOf(BrowserRestartedError);
  });

  it('[when]:the next page opens after a lost browser, [then]:one new browser replaces it and reads', async () => {
    const registry = registryFor();
    const page = registry.forRun(runOf());
    await page.open(origin);
    driver.sessions[0]!.lost = true;
    await page.read(1).catch((error: unknown) => error);

    await page.open(origin);

    expect(driver.sessions).toHaveLength(2);
    expect((await page.read(1)).title).toBe('t');
  });

  it('[when]:the replacement is lost too, [then]:the run fails with kernel_unavailable', async () => {
    const registry = registryFor();
    const page = registry.forRun(runOf());
    await page.open(origin);
    driver.sessions[0]!.lost = true;
    await page.read(1).catch((error: unknown) => error);
    driver.sessions[1]!.lost = true;

    const failure = await page.read(1).catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(RunFailedError);
    expect(failure).toMatchObject({ code: 'kernel_unavailable' });
    expect(driver.sessions).toHaveLength(2);
  });

  it('[when]:a browser was lost in an earlier run, [then]:the next run may replace it once again', async () => {
    const registry = registryFor();
    const first = runOf();
    const firstPage = registry.forRun(first);
    await firstPage.open(origin);
    driver.sessions[0]!.lost = true;
    await expect(firstPage.read(1)).rejects.toBeInstanceOf(BrowserRestartedError);
    await registry.endRun(first.runId, true);

    driver.sessions[1]!.lost = true;
    const second = registry.forRun(runOf());
    await expect(second.open(origin)).rejects.toBeInstanceOf(BrowserRestartedError);
    expect(driver.sessions).toHaveLength(3);
  });

  it('[when]:a delete failed, [then]:it is repeated for the user before the next create', async () => {
    const registry = registryFor();
    const first = runOf();
    await registry.forRun(first).open(origin);
    driver.sessions[0]!.failDelete = true;
    await registry.endRun(first.runId, false);
    driver.calls.length = 0;

    await registry.forRun(runOf()).open(origin);

    expect(driver.calls).toEqual(['deleteForUser:u1', 'create:u1']);
  });

  it('[when]:no delete failed, [then]:no extra delete runs before a create', async () => {
    const registry = registryFor();
    await registry.forRun(runOf()).open(origin);

    expect(driver.calls).toEqual(['create:u1']);
  });

  it('[when]:the driver cannot create, [then]:the run fails with the driver code', async () => {
    driver.failCreate = new BrowserUnavailableError('browser_limit');
    const registry = registryFor();

    const opening = registry.forRun(runOf()).open(origin);

    await expect(opening).rejects.toMatchObject({ code: 'browser_limit' });
  });

  it('[when]:the run was aborted, [then]:a page action throws RunCancelledError without creating a browser', async () => {
    const controller = new AbortController();
    const registry = registryFor();
    const page = registry.forRun(runOf('c1', 'u1', controller.signal));
    controller.abort();

    await expect(page.open(origin)).rejects.toBeInstanceOf(RunCancelledError);
    expect(driver.calls).toEqual([]);
  });

  it('[when]:the run is cancelled while its browser is being created, [then]:the creation is stopped and the run is cancelled', async () => {
    driver.createHangs = true;
    const controller = new AbortController();
    const page = registryFor().forRun(runOf('c1', 'u1', controller.signal));

    const opening = page.open(origin);
    await vi.waitFor(() => expect(driver.calls).toEqual(['create:u1']));
    controller.abort();

    await expect(opening).rejects.toBeInstanceOf(RunCancelledError);
  });

  it('[when]:the run is cancelled while a page call is in flight, [then]:the call is stopped and the run is cancelled', async () => {
    const controller = new AbortController();
    const page = registryFor().forRun(runOf('c1', 'u1', controller.signal));
    await page.open(origin);
    const session = driver.sessions[0] as FakeSession;
    session.executeHangs = true;

    const reading = page.currentUrl();
    await new Promise((resolve) => setTimeout(resolve, 20));
    controller.abort();

    await expect(reading).rejects.toBeInstanceOf(RunCancelledError);
  });

  it('[when]:the browser is deleted while the run acts, [then]:the action is cancelled and no replacement is made', async () => {
    const registry = registryFor();
    const page = registry.forRun(runOf('c1'));
    await page.open(origin);
    await registry.endConversation('c1');

    await expect(page.read(1)).rejects.toBeInstanceOf(RunCancelledError);
    expect(driver.sessions).toHaveLength(1);
  });

  it('[when]:a page opens on staging, [then]:a replay starts once and its id is in the summary', async () => {
    const registry = registryFor('staging');
    const run = runOf();
    const page = registry.forRun(run);
    await page.open(origin);

    await page.open(origin);

    expect(driver.sessions[0]?.replaysStarted).toBe(1);
    expect(registry.summary(run.runId)?.replayIds).toEqual(['replay-session-1-1']);
  });

  it('[when]:a page opens on production, [then]:no replay starts', async () => {
    const registry = registryFor('production');
    const run = runOf();
    await registry.forRun(run).open(origin);

    await registry.resumeReplay(run.runId);

    expect(driver.sessions[0]?.replaysStarted).toBe(0);
    expect(registry.summary(run.runId)?.replayIds).toEqual([]);
  });

  it('[when]:the replay is paused, [then]:it stops and a page opened meanwhile starts none', async () => {
    const registry = registryFor();
    const run = runOf();
    const page = registry.forRun(run);
    await page.open(origin);
    await registry.pauseReplay(run.runId);

    await page.open(origin);

    expect(driver.sessions[0]?.replaysStopped).toEqual(['replay-session-1-1']);
    expect(driver.sessions[0]?.replaysStarted).toBe(1);
  });

  it('[when]:a paused replay is resumed, [then]:a new replay starts and both ids are kept', async () => {
    const registry = registryFor();
    const run = runOf();
    await registry.forRun(run).open(origin);
    await registry.pauseReplay(run.runId);

    await registry.resumeReplay(run.runId);

    expect(registry.summary(run.runId)?.replayIds).toEqual(['replay-session-1-1', 'replay-session-1-2']);
  });

  it('[when]:the run ends, [then]:the active replay stops and the summary still answers', async () => {
    const registry = registryFor();
    const run = runOf();
    await registry.forRun(run).open(origin);

    await registry.endRun(run.runId, false);

    expect(driver.sessions[0]?.replaysStopped).toEqual(['replay-session-1-1']);
    expect(registry.summary(run.runId)).toEqual({
      sessionId: 'session-1',
      siteHost: new URL(origin).host,
      replayIds: ['replay-session-1-1'],
    });
  });

  it('[when]:a replay cannot start, [then]:the page still opens and a warning is logged', async () => {
    const registry = registryFor();
    const originalCreate = driver.create.bind(driver);
    vi.spyOn(driver, 'create').mockImplementation(async (userId) => {
      const session = (await originalCreate(userId)) as FakeSession;
      session.failReplay = true;
      return session;
    });

    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const page = registry.forRun(runOf());

    const view = await page.open(origin);

    expect(view.title).toBe('t');
    expect(warn).toHaveBeenCalled();
  });

  it('[when]:a live view is requested, [then]:the replay is paused first and the link comes back', async () => {
    const registry = registryFor();
    const run = runOf();
    await registry.forRun(run).open(origin);

    const link = await registry.liveViewLink(run);

    expect(link.url).toBe('https://live.example/x');
    expect(driver.sessions[0]?.replaysStopped).toEqual(['replay-session-1-1']);
  });

  it('[when]:a run has a browser, [then]:activeFor exposes a gate that blocks its reads', async () => {
    const registry = registryFor();
    const run = runOf();
    const page = registry.forRun(run);
    await page.open(origin);

    registry.activeFor(run.runId)?.gate.lock();

    await expect(page.read(1)).rejects.toBeInstanceOf(SecretOnPageError);
  });

  it('[when]:the active browser is deleted through activeFor, [then]:the session is deleted and the next run creates a new one', async () => {
    const registry = registryFor();
    const run = runOf();
    await registry.forRun(run).open(origin);

    await registry.activeFor(run.runId)?.delete();
    await registry.forRun(runOf()).open(origin);

    expect(driver.sessions[0]?.deletes).toBe(1);
    expect(driver.sessions).toHaveLength(2);
  });

  it('[when]:deleteAll hangs, [then]:it still finishes within 10 seconds', async () => {
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    vi.useFakeTimers();
    driver.deleteAllHangs = true;
    const registry = registryFor();
    let done = false;

    const pending = registry.deleteAll().then(() => {
      done = true;
    });
    await vi.advanceTimersByTimeAsync(9_999);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await pending;

    expect(done).toBe(true);
    expect(driver.deleteAllSignal?.aborted).toBe(true);
  });

  it('[when]:a user is deleted, [then]:the driver deletes the browser and the next run creates a new one', async () => {
    const registry = registryFor();
    const run = runOf();
    await registry.forRun(run).open(origin);
    await registry.endRun(run.runId, true);

    await registry.deleteForUser('u1');
    driver.calls.length = 0;

    await registry.forRun(runOf()).open(origin);

    expect(driver.calls).toEqual(['create:u1']);
  });

  it('[when]:a profile is deleted, [then]:the driver is asked to delete it', async () => {
    await registryFor().deleteProfile('u1');

    expect(driver.calls).toEqual(['deleteProfile:u1']);
  });
});
