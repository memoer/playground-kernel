import { Logger } from '@nestjs/common';
import type { Kysely } from 'kysely';
import type { Database } from '@/adapter/outbound/kysely/schema.js';
import { ConversationEventAdapter } from '@/adapter/outbound/repository/conversation-event.adapter.js';
import { ConversationAdapter } from '@/adapter/outbound/repository/conversation.adapter.js';
import { QuestionAdapter } from '@/adapter/outbound/repository/question.adapter.js';
import { RunAdapter } from '@/adapter/outbound/repository/run.adapter.js';
import type { BrowserPages, BrowserSummary } from '@/application/port/outbound/browser-page.port.js';
import type { AgentLoop } from '@/application/service/agent/agent-loop.js';
import type { AgentTextBook } from '@/application/service/agent/agent-text-book.js';
import type { AgentTexts } from '@/application/service/agent/agent-texts.js';
import type { LoginDesk } from '@/application/service/agent/collaborators.js';
import { EventLog } from '@/application/service/conversation/event-log.js';
import { ImageStore } from '@/application/service/conversation/image-store.js';
import { QuestionDesk } from '@/application/service/conversation/question-desk.js';
import { RunCancelledError } from '@/application/service/run/run-cancelled-error.js';
import type { RunContext, RunOutcome } from '@/application/service/run/run-context.js';
import type { RunReporter } from '@/application/service/run/run-reporter.js';
import { RunRegistry } from '@/application/service/run/run-registry.js';
import { KoreaDate } from '@/lib/korea-date.js';
import { loadSeededTexts } from '../../../__support__/agent-texts.js';
import { startTestDatabase } from '../../../__support__/test-database.js';

function deferred<T = void>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

const completed = (answer = '끝났어요'): RunOutcome => ({ status: 'completed', answer, result: 'succeeded' });

describe('RunRegistry', { timeout: 30_000 }, () => {
  let db: Kysely<Database>;
  let stop: () => Promise<void>;
  beforeAll(async () => {
    ({ db, stop } = await startTestDatabase());
    texts = await loadSeededTexts();
  }, 90_000);

  afterAll(async () => {
    await stop();
  });

  let runs: RunAdapter;
  let log: EventLog;
  let conversations: ConversationAdapter;
  let registry: RunRegistry;

  let script: (run: RunContext) => Promise<RunOutcome>;
  const seen: RunContext[] = [];
  const order: string[] = [];
  let snapshots: Record<string, string | undefined>;
  let failures: Record<string, Error>;
  let loadError: Error | null;
  let reporterGate: Promise<void> | null;
  let reporterSignal: AbortSignal | undefined;
  let reportStarted: ReturnType<typeof deferred<void>>;
  let cancelWaitMs: number | undefined;
  let reportAbortedAtStart: boolean | undefined;
  let reported: { runId: string; sessionId: string | null }[];
  let browserEnds: { runId: string; keep: boolean }[];
  let userId: string;
  let conversationId: string;

  let texts: AgentTexts;

  async function newConversation(forUser = userId): Promise<string> {
    return conversations.insertByUserId(forUser);
  }

  async function newUser(): Promise<string> {
    const row = await db
      .insertInto('users')
      .values({ display_name: 'u', access_key_hash: crypto.randomUUID(), revoked_at: null })
      .returning('id')
      .executeTakeFirstOrThrow();
    return row.id;
  }

  async function currentOrder(runId: string): Promise<string> {
    const run = await runs.findById(runId);
    const ended = (await log.after(run?.conversationId ?? '', 0)).some((e) => e.type === 'run_ended');
    return `${run?.status}/${ended ? 'event' : 'no-event'}`;
  }

  beforeEach(async () => {
    await db.deleteFrom('conversations').execute();
    await db.deleteFrom('users').execute();
    seen.length = 0;
    order.length = 0;
    snapshots = {};
    failures = {};
    loadError = null;
    reporterGate = null;
    reporterSignal = undefined;
    reportStarted = deferred();
    cancelWaitMs = undefined;
    reportAbortedAtStart = undefined;
    reported = [];
    browserEnds = [];
    script = () => Promise.resolve(completed());
    runs = new RunAdapter(db);
    conversations = new ConversationAdapter(db);
    log = new EventLog(new ConversationEventAdapter(db), new RunAdapter(db), new ImageStore());
    userId = await newUser();
    conversationId = await newConversation();

    const loop = {
      run: (run: RunContext) => {
        seen.push(run);
        return script(run);
      },
    } as unknown as AgentLoop;
    const book = {
      load: () => (loadError ? Promise.reject(loadError) : Promise.resolve(texts)),
    } as unknown as AgentTextBook;
    const summary: BrowserSummary = { sessionId: 'session-1', siteHost: 'example.com', replayIds: ['replay-1'] };
    const pages = {
      endRun: async (runId: string, keep: boolean) => {
        order.push('browser');
        browserEnds.push({ runId, keep });
        snapshots.browser = await currentOrder(runId);
        if (failures.browser) {
          throw failures.browser;
        }
      },
      summary: () => {
        if (failures.summary) {
          throw failures.summary;
        }
        return summary;
      },
    } as unknown as BrowserPages;
    const login = {
      endRun: (runId: string) => {
        order.push('login');
        if (failures.login) {
          return Promise.reject(failures.login);
        }
        return currentOrder(runId).then((value) => {
          snapshots.login = value;
        });
      },
    } as unknown as LoginDesk;
    const reporter = {
      report: async (runId: string, sessionId: string | null, signal?: AbortSignal) => {
        reporterSignal = signal;
        reportAbortedAtStart = signal?.aborted;
        order.push('reporter');
        snapshots.reporter = await currentOrder(runId);
        reported.push({ runId, sessionId });
        reportStarted.resolve();
        await Promise.race([
          reporterGate,
          new Promise<void>((resolve) => {
            if (signal?.aborted) {
              resolve();
            }
            signal?.addEventListener('abort', () => resolve());
          }),
        ]);
        if (failures.reporter) {
          throw failures.reporter;
        }
      },
    } as unknown as RunReporter;
    registry = new RunRegistry(
      runs,
      log,
      book,
      loop,
      pages,
      login,
      reporter,
      new KoreaDate(() => new Date('2026-12-22T01:00:00.000Z')),
      { cancelWaitMs, reportWaitMs: 100 },
    );
  });

  afterEach(async () => {
    await registry.abortAll();
  }, 30_000);

  function message(text = '날씨 알려줘', clientMessageId: string = crypto.randomUUID()) {
    return { conversationId, userId, permissionLevel: 'allow_all' as const, clientMessageId, text };
  }

  async function begin(text?: string): Promise<string> {
    const result = await registry.start(message(text));
    expect(result.kind).toBe('started');
    return (result as { runId: string }).runId;
  }

  async function finished(): Promise<void> {
    await reportStarted.promise;
  }

  async function until(check: () => unknown): Promise<void> {
    await vi.waitFor(check, { timeout: 25_000, interval: 20 });
  }

  async function eventTypes(forConversation = conversationId): Promise<string[]> {
    return (await log.after(forConversation, 0)).map((event) => event.type);
  }

  describe('starting a run', () => {
    it('[when]:a message starts a run, [then]:the answer is the new run id and the row is running', async () => {
      const gate = deferred<RunOutcome>();
      script = () => gate.promise;

      const result = await registry.start(message());

      expect(result.kind).toBe('started');
      const runId = (result as { runId: string }).runId;
      expect((await runs.findById(runId))?.status).toBe('running');
      gate.resolve(completed());
    });

    it('[when]:the run has not started working, [then]:the reply came before the run was given its context', async () => {
      const gate = deferred<RunOutcome>();
      script = () => gate.promise;

      await registry.start(message());

      expect(seen).toHaveLength(0);
      gate.resolve(completed());
      await finished();
    });

    it('[when]:the run begins, [then]:its context holds the texts, today, the level, the text and a live signal', async () => {
      const gate = deferred<RunOutcome>();
      script = () => gate.promise;
      const runId = await begin('  날씨 알려줘 ');

      await until(() => expect(seen).toHaveLength(1));

      const run = seen[0] as RunContext;
      expect(run).toMatchObject({
        runId,
        conversationId,
        userId,
        permissionLevel: 'allow_all',
        userText: '  날씨 알려줘 ',
        today: '2026-12-22 (화)',
        history: [],
        texts,
      });
      expect(run.signal.aborted).toBe(false);
      gate.resolve(completed());
    });

    it('[when]:a run finishes, [then]:the events read user_message, run_started and run_ended with the answer', async () => {
      const runId = await begin('안녕');

      await finished();

      const events = await log.after(conversationId, 0);
      expect(events.map((e) => [e.type, e.payload])).toEqual([
        ['user_message', { text: '안녕' }],
        ['run_started', { runId }],
        ['run_ended', { runId, status: 'completed', answer: '끝났어요' }],
      ]);
    });

    it('[when]:a run fails with a code, [then]:run_ended carries the failure code', async () => {
      script = () =>
        Promise.resolve({ status: 'failed', answer: '못 했어요', result: 'failed', failureCode: 'turn_limit' });
      const runId = await begin();

      await finished();

      const ended = (await log.after(conversationId, 0)).find((e) => e.type === 'run_ended');
      expect(ended?.payload).toEqual({ runId, status: 'failed', answer: '못 했어요', failureCode: 'turn_limit' });
    });

    it('[when]:the run ends, [then]:the row holds the status, answer, result, site host and replay ids', async () => {
      const runId = await begin();

      await finished();

      expect(await runs.findById(runId)).toMatchObject({
        status: 'completed',
        answer: '끝났어요',
        result: 'succeeded',
        siteHost: 'example.com',
        replayIds: ['replay-1'],
      });
    });
  });

  describe('repeats and limits', () => {
    it('[when]:the same clientMessageId comes twice, [then]:the same run id returns and only one run works', async () => {
      const clientMessageId = crypto.randomUUID();
      const first = await registry.start(message('a', clientMessageId));
      await finished();

      const second = await registry.start(message('a', clientMessageId));

      expect(second).toEqual({ kind: 'repeated', runId: (first as { runId: string }).runId });
      expect(seen).toHaveLength(1);
      expect(await eventTypes()).toEqual(['user_message', 'run_started', 'run_ended']);
    });

    it('[when]:a second message comes during a run, [then]:it is busy with this conversation and run', async () => {
      const gate = deferred<RunOutcome>();
      script = () => gate.promise;
      const runId = await begin();

      const second = await registry.start(message('another'));

      expect(second).toEqual({ kind: 'busy', conversationId, runId });
      gate.resolve(completed());
    });

    it('[when]:the user has a run in another conversation, [then]:busy names that conversation', async () => {
      const gate = deferred<RunOutcome>();
      script = () => gate.promise;
      const runId = await begin();
      const other = await newConversation();

      const result = await registry.start({ ...message('x'), conversationId: other });

      expect(result).toEqual({ kind: 'busy', conversationId, runId });
      gate.resolve(completed());
    });

    it('[when]:another user starts while this one runs, [then]:that run starts', async () => {
      const gate = deferred<RunOutcome>();
      script = () => gate.promise;
      await begin();
      const otherUser = await newUser();
      const otherConversation = await newConversation(otherUser);

      const result = await registry.start({
        ...message('hi'),
        userId: otherUser,
        conversationId: otherConversation,
      });

      expect(result.kind).toBe('started');
      gate.resolve(completed());
    });

    it('[when]:the same message is sent at the same moment twice, [then]:one run starts', async () => {
      const gate = deferred<RunOutcome>();
      script = () => gate.promise;
      const clientMessageId = crypto.randomUUID();

      const twin = message('a', clientMessageId);

      const results = await Promise.all([registry.start(twin), registry.start(twin)]);

      expect(results.map((r) => r.kind).sort()).toEqual(['repeated', 'started']);
      gate.resolve(completed());
    });
  });

  describe('history', () => {
    it('[when]:earlier runs exist, [then]:the history holds their texts and answers, and a run without an answer is left out', async () => {
      await runs.insert({ conversationId, userId, clientMessageId: 'old-1', userText: '첫째' });
      await runs.updateToEnded((await runs.findActiveByUserId(userId))?.id ?? '', {
        status: 'completed',
        answer: '첫 답',
        result: 'succeeded',
        failureCode: null,
        siteHost: null,
        replayIds: [],
      });
      await runs.insert({ conversationId, userId, clientMessageId: 'old-2', userText: '둘째' });
      await runs.updateUnfinishedToInterrupted();

      await begin('셋째');
      await until(() => expect(seen).toHaveLength(1));

      expect(seen[0]?.history).toEqual([
        { role: 'user', text: '첫째' },
        { role: 'assistant', text: '첫 답' },
      ]);
    });
  });

  describe('when a run ends', () => {
    it('[when]:a run completes, [then]:the steps run login, browser, row, event, reporter in that order', async () => {
      await begin();

      await finished();

      expect(order).toEqual(['login', 'browser', 'reporter']);
      expect(snapshots).toEqual({
        login: 'running/no-event',
        browser: 'running/no-event',
        reporter: 'completed/event',
      });
    });

    it('[when]:the run ends, [then]:the reporter gets the session id of the browser', async () => {
      const runId = await begin();

      await finished();

      expect(reported).toEqual([{ runId, sessionId: 'session-1' }]);
    });

    it.each([
      ['completed', true],
      ['cancelled', true],
      ['failed', false],
    ] as const)('[when]:the run ends %s, [then]:the browser is kept is %s', async (status, keep) => {
      script = () => Promise.resolve({ status, answer: '답', result: 'failed' });
      const runId = await begin();

      await finished();

      expect(browserEnds).toEqual([{ runId, keep }]);
    });

    it.each(['login', 'browser', 'summary'])(
      '[when]:the %s step fails, [then]:the row, the event and the reporter still come',
      async (step) => {
        failures[step] = new Error('down');
        const runId = await begin();

        await finished();

        expect((await runs.findById(runId))?.status).toBe('completed');
        expect(await eventTypes()).toContain('run_ended');
      },
    );

    it.each(['browser', 'summary'])('[when]:the %s step fails, [then]:the browser step has still run', async (step) => {
      failures[step] = new Error('down');
      await begin();

      await finished();

      expect(order).toContain('browser');
    });

    it('[when]:the login step fails, [then]:the browser step still runs', async () => {
      failures.login = new Error('down');
      await begin();

      await finished();

      expect(order).toEqual(['login', 'browser', 'reporter']);
    });

    it('[when]:Kernel is down for the browser and the summary, [then]:the row and the event hold the answer and the reporter gets no session', async () => {
      failures.browser = new Error('kernel down');
      failures.summary = new Error('kernel down');
      const runId = await begin();

      await finished();

      expect(await runs.findById(runId)).toMatchObject({ status: 'completed', answer: '끝났어요', siteHost: null });
      expect(reported).toEqual([{ runId, sessionId: null }]);
    });

    it('[when]:the reporter fails, [then]:nothing else is lost', async () => {
      failures.reporter = new Error('kernel down');
      const runId = await begin();

      await finished();

      expect((await runs.findById(runId))?.status).toBe('completed');
      expect(await eventTypes()).toContain('run_ended');
    });

    it('[when]:the reporter never returns, [then]:the answer is out and the next message is accepted', async () => {
      reporterGate = new Promise(() => undefined);
      await begin();
      await finished();

      const next = await registry.start(message('다음'));

      expect(next.kind).toBe('started');
      expect(await eventTypes()).toContain('run_ended');
    });

    it('[when]:the loop throws, [then]:the run fails as internal_error with a sentence from the texts', async () => {
      script = () => Promise.reject(new Error('boom'));
      const runId = await begin();

      await finished();

      expect(await runs.findById(runId)).toMatchObject({
        status: 'failed',
        failureCode: 'internal_error',
        answer: '제 쪽에서 문제가 생겨서 일을 끝내지 못했어요. 잠시 뒤에 다시 요청해 주세요.',
      });
      expect(browserEnds).toEqual([{ runId, keep: false }]);
    });

    it('[when]:the texts cannot load, [then]:the run fails as internal_error with one plain Korean answer and the loop never runs', async () => {
      loadError = new Error('texts broken');
      const runId = await begin();

      await finished();

      const row = await runs.findById(runId);
      expect(row).toMatchObject({ status: 'failed', failureCode: 'internal_error' });
      expect(row?.answer).toMatch(/[가-힣]/);
      expect(seen).toHaveLength(0);
      expect(browserEnds).toEqual([{ runId, keep: false }]);
      expect(await eventTypes()).toEqual(['user_message', 'run_started', 'run_ended']);
    });
  });

  describe('cancelling', () => {
    function waitForAbort(): (run: RunContext) => Promise<RunOutcome> {
      return (run) =>
        new Promise((resolve) => {
          run.signal.addEventListener('abort', () =>
            resolve({ status: 'cancelled', answer: '멈췄어요', result: 'failed' }),
          );
        });
    }

    it('[when]:a run is cancelled while an action runs, [then]:the signal aborts and the run ends once as cancelled', async () => {
      script = waitForAbort();
      const runId = await begin();
      await until(() => expect(seen).toHaveLength(1));

      registry.cancel(runId);
      await finished();

      expect(seen[0]?.signal.aborted).toBe(true);
      expect((await runs.findById(runId))?.status).toBe('cancelled');
      expect((await eventTypes()).filter((type) => type === 'run_ended')).toHaveLength(1);
      expect(browserEnds).toEqual([{ runId, keep: true }]);
    });

    it('[when]:cancel is called twice, [then]:the run still ends once', async () => {
      script = waitForAbort();
      const runId = await begin();
      await until(() => expect(seen).toHaveLength(1));

      registry.cancel(runId);
      registry.cancel(runId);
      await finished();

      expect((await eventTypes()).filter((type) => type === 'run_ended')).toHaveLength(1);
      expect(reported).toHaveLength(1);
    });

    it('[when]:an unknown run is cancelled, [then]:nothing happens', () => {
      expect(() => registry.cancel(crypto.randomUUID())).not.toThrow();
    });

    it('[when]:a run is cancelled while a question is open, [then]:the question closes as cancelled and the run ends once', async () => {
      const desk = new QuestionDesk(new QuestionAdapter(db), runs, log, () => new Date('2026-12-22T01:00:00.000Z'));
      script = async (run) => {
        try {
          await desk.ask(run, {
            kind: 'approve_action',
            text: '눌러도 될까요?',
            options: [
              { id: 'approve', label: '승인' },
              { id: 'reject', label: '거절' },
            ],
          });
          return completed();
        } catch (error) {
          if (error instanceof RunCancelledError) {
            return { status: 'cancelled', answer: '멈췄어요', result: 'failed' };
          }
          throw error;
        }
      };
      const runId = await begin();
      await until(async () => expect(await eventTypes()).toContain('question_asked'));

      registry.cancel(runId);
      await finished();

      const types = await eventTypes();
      expect(types.filter((type) => type === 'question_closed')).toHaveLength(1);
      expect(types.indexOf('question_closed')).toBeLessThan(types.indexOf('run_ended'));
      const closed = (await log.after(conversationId, 0)).find((e) => e.type === 'question_closed');
      expect(closed?.payload).toMatchObject({ status: 'cancelled' });
      expect(types.filter((type) => type === 'run_ended')).toHaveLength(1);
      expect((await runs.findById(runId))?.status).toBe('cancelled');
    });

    it('[when]:a conversation is cancelled and the run has not ended, [then]:the promise is not settled', async () => {
      const slowEnd = deferred<RunOutcome>();
      script = (run) =>
        new Promise((resolve) => {
          run.signal.addEventListener('abort', () => void slowEnd.promise.then(resolve));
        });
      await begin();
      await until(() => expect(seen).toHaveLength(1));
      let settled = false;

      const waiting = registry.cancelConversation(conversationId).then(() => {
        settled = true;
      });
      await new Promise((resolve) => setTimeout(resolve, 50));

      expect(settled).toBe(false);
      slowEnd.resolve({ status: 'cancelled', answer: '멈췄어요', result: 'failed' });
      await waiting;
    });

    it('[when]:a conversation is cancelled and the run ends, [then]:the promise settles with the run cancelled', async () => {
      const slowEnd = deferred<RunOutcome>();
      script = (run) =>
        new Promise((resolve) => {
          run.signal.addEventListener('abort', () => void slowEnd.promise.then(resolve));
        });
      const runId = await begin();
      await until(() => expect(seen).toHaveLength(1));
      const waiting = registry.cancelConversation(conversationId);

      slowEnd.resolve({ status: 'cancelled', answer: '멈췄어요', result: 'failed' });
      await waiting;

      expect((await runs.findById(runId))?.status).toBe('cancelled');
      expect(await eventTypes()).toContain('run_ended');
    });

    it('[when]:a run does not end after the conversation is cancelled, [then]:the cancel settles after the wait limit', async () => {
      cancelWaitMs = 100;
      const release = deferred<RunOutcome>();
      registry = new RunRegistry(
        runs,
        log,
        { load: () => Promise.resolve(texts) } as unknown as AgentTextBook,
        { run: () => release.promise } as unknown as AgentLoop,
        { endRun: () => Promise.resolve(), summary: () => null } as unknown as BrowserPages,
        { endRun: () => Promise.resolve() } as unknown as LoginDesk,
        { report: () => Promise.resolve() } as unknown as RunReporter,
        new KoreaDate(() => new Date('2026-12-22T01:00:00.000Z')),
        { cancelWaitMs },
      );
      await registry.start(message());

      await expect(registry.cancelConversation(conversationId)).resolves.toBeUndefined();
      release.resolve({ status: 'cancelled', answer: '멈췄어요', result: 'failed' });
    });

    it('[when]:a conversation without a run is cancelled, [then]:it settles', async () => {
      await expect(registry.cancelConversation(conversationId)).resolves.toBeUndefined();
    });
  });

  describe('the end of a run under a deadline', () => {
    const unendingUntilAborted = (signal: AbortSignal | undefined): Promise<void> =>
      new Promise<void>((_resolve, reject) => {
        signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
      });

    function registryWith(
      loop: AgentLoop['run'],
      ends: { login: (signal?: AbortSignal) => Promise<void>; browser: (signal?: AbortSignal) => Promise<void> },
      options: { cancelWaitMs?: number; abortWaitMs?: number },
    ): RunRegistry {
      return new RunRegistry(
        runs,
        log,
        { load: () => Promise.resolve(texts) } as unknown as AgentTextBook,
        { run: loop } as unknown as AgentLoop,
        {
          endRun: (_id: string, _keep: boolean, signal?: AbortSignal) => ends.browser(signal),
          summary: () => null,
        } as unknown as BrowserPages,
        { endRun: (_id: string, signal?: AbortSignal) => ends.login(signal) } as unknown as LoginDesk,
        { report: () => Promise.resolve() } as unknown as RunReporter,
        new KoreaDate(() => new Date('2026-12-22T01:00:00.000Z')),
        options,
      );
    }

    const cancelled = () => Promise.resolve<RunOutcome>({ status: 'cancelled', answer: '멈췄어요', result: 'failed' });

    it('[when]:an end step does not settle after the conversation is cancelled, [then]:the cancel settles at the limit, the step is aborted and the later steps still run', async () => {
      const signals: Record<string, AbortSignal | undefined> = {};
      let browserEnded = false;
      registry = registryWith(
        cancelled,
        {
          login: (signal) => {
            signals.login = signal;
            return unendingUntilAborted(signal);
          },
          browser: (signal) => {
            signals.browser = signal;
            browserEnded = true;
            return Promise.resolve();
          },
        },
        { cancelWaitMs: 100 },
      );
      const started = await registry.start(message());
      const runId = (started as { runId: string }).runId;

      await registry.cancelConversation(conversationId);

      expect(signals.login?.aborted).toBe(true);
      await until(async () => expect((await runs.findById(runId))?.status).toBe('cancelled'));
      expect(browserEnded).toBe(true);
      await until(async () => expect(await eventTypes()).toContain('run_ended'));
    });

    it('[when]:an end step does not settle at shutdown, [then]:abortAll settles at the limit and aborts the step', async () => {
      let browserSignal: AbortSignal | undefined;
      registry = registryWith(
        cancelled,
        {
          login: () => Promise.resolve(),
          browser: (signal) => {
            browserSignal = signal;
            return unendingUntilAborted(signal);
          },
        },
        { abortWaitMs: 100 },
      );
      await registry.start(message());
      await until(() => expect(browserSignal).toBeDefined());

      await registry.abortAll();

      expect(browserSignal?.aborted).toBe(true);
    });

    it('[when]:a run does not end at shutdown, [then]:abortAll settles at the limit and logs the run id', async () => {
      const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      registry = registryWith(
        () => new Promise(() => undefined),
        { login: () => Promise.resolve(), browser: () => Promise.resolve() },
        { abortWaitMs: 100 },
      );
      const started = await registry.start(message());
      const runId = (started as { runId: string }).runId;

      await registry.abortAll();

      expect(warn).toHaveBeenCalledWith(expect.stringContaining(runId));
      warn.mockRestore();
    });

    it('[when]:the run ends in time, [then]:the end steps get a signal that is not aborted', async () => {
      let loginSignal: AbortSignal | undefined;
      registry = registryWith(
        cancelled,
        {
          login: (signal) => {
            loginSignal = signal;
            return Promise.resolve();
          },
          browser: () => Promise.resolve(),
        },
        { cancelWaitMs: 5_000 },
      );
      await registry.start(message());

      await registry.cancelConversation(conversationId);
      await until(async () => expect(await eventTypes()).toContain('run_ended'));

      expect(loginSignal?.aborted).toBe(false);
    });
  });

  describe('shutdown and start', () => {
    it('[when]:abortAll is called, [then]:every live run is aborted and ended, and new messages are refused', async () => {
      script = (run) =>
        new Promise((resolve) => {
          run.signal.addEventListener('abort', () =>
            resolve({ status: 'cancelled', answer: '멈췄어요', result: 'failed' }),
          );
        });
      const runId = await begin();
      await until(() => expect(seen).toHaveLength(1));

      await registry.abortAll();

      expect((await runs.findById(runId))?.status).toBe('cancelled');
      const late = message('late');

      expect(await registry.start(late)).toEqual({ kind: 'stopping' });
    });

    it('[when]:abortAll is called while a report is in flight, [then]:the report is told to stop and abortAll waits for it', async () => {
      reporterGate = new Promise(() => undefined);
      await begin();
      await until(() => expect(reported).toHaveLength(1));

      await registry.abortAll();

      expect(reporterSignal?.aborted).toBe(true);
    });

    it('[when]:abortAll runs while a message is being inserted, [then]:the run never works, ends interrupted with its event, and the sender gets stopping', async () => {
      const gate = deferred();
      const insert = runs.insert.bind(runs);
      vi.spyOn(runs, 'insert').mockImplementation(async (input) => {
        await gate.promise;
        return insert(input);
      });
      const starting = registry.start(message('늦은 메시지'));
      await registry.abortAll();

      gate.resolve();

      expect(await starting).toEqual({ kind: 'stopping' });
      const events = await log.after(conversationId, 0);
      const ended = events.find((event) => event.type === 'run_ended');
      expect(seen).toHaveLength(0);
      expect(ended?.payload).toMatchObject({ status: 'interrupted', failureCode: 'server_restarted' });
      const stored = await db.selectFrom('runs').select(['status', 'failure_code']).execute();
      expect(stored).toEqual([{ status: 'interrupted', failure_code: 'server_restarted' }]);
    });

    it('[when]:a run ends while abortAll waits for the runs, [then]:its report starts with a live signal', async () => {
      script = (run) =>
        new Promise((resolve) => {
          run.signal.addEventListener('abort', () =>
            resolve({ status: 'cancelled', answer: '멈췄어요', result: 'failed' }),
          );
        });
      await begin();
      await until(() => expect(seen).toHaveLength(1));

      await registry.abortAll();

      expect(reportAbortedAtStart).toBe(false);
      expect(reporterSignal?.aborted).toBe(true);
    });

    it('[when]:the server starts with runs left running, [then]:they become interrupted', async () => {
      const row = await runs.insert({ conversationId, userId, clientMessageId: 'left', userText: 'x' });

      await registry.interruptLeftovers();

      expect((await runs.findById(row.run.id))?.status).toBe('interrupted');
    });
  });
});
