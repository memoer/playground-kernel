import { Logger } from '@nestjs/common';
import type { Kysely } from 'kysely';
import { RunAdapter } from '@/adapter/outbound/repository/run.adapter.js';
import type { Database } from '@/adapter/outbound/kysely/schema.js';
import type {
  TaskObservation,
  TaskReports,
  TaskResult,
  TaskStart,
} from '@/application/port/outbound/task-report.port.js';
import type { EndedRun } from '@/application/port/outbound/run.port.js';
import { RunReporter } from '@/application/service/run/run-reporter.js';
import { startTestDatabase } from '../../../__support__/test-database.js';

class FakeReports implements TaskReports {
  public readonly starts: TaskStart[] = [];
  public readonly results: TaskResult[] = [];
  public readonly observations: TaskObservation[] = [];
  public readonly counted: { sessionId: string; since: Date }[] = [];
  public readonly signals: Record<string, AbortSignal | undefined> = {};
  public failResult: Error | null = null;
  public failStart: Error | null = null;

  public createTask(start: TaskStart, signal?: AbortSignal): Promise<string> {
    this.signals.createTask = signal;
    if (this.failStart) {
      return Promise.reject(this.failStart);
    }
    this.starts.push(start);
    return Promise.resolve(`task-${this.starts.length}`);
  }

  public reportResult(result: TaskResult, signal?: AbortSignal): Promise<void> {
    this.signals.reportResult = signal;
    if (this.failResult) {
      return Promise.reject(this.failResult);
    }
    this.results.push(result);
    return Promise.resolve();
  }

  public reportObservation(observation: TaskObservation, signal?: AbortSignal): Promise<void> {
    this.signals.reportObservation = signal;
    this.observations.push(observation);
    return Promise.resolve();
  }

  public countBrowserEvents(sessionId: string, since: Date, signal?: AbortSignal): Promise<Record<string, number>> {
    this.signals.countBrowserEvents = signal;
    this.counted.push({ sessionId, since });
    return Promise.resolve({ 'net.error': 2 });
  }

  public everything(): string {
    return JSON.stringify([this.starts, this.results, this.observations, this.counted]);
  }
}

describe('RunReporter', () => {
  let db: Kysely<Database>;
  let stop: () => Promise<void>;
  let runs: RunAdapter;
  beforeAll(async () => {
    ({ db, stop } = await startTestDatabase());
    runs = new RunAdapter(db);
  }, 90_000);

  afterAll(async () => {
    await stop();
  });

  let reports: FakeReports;
  let reporter: RunReporter;

  beforeEach(() => {
    reports = new FakeReports();
    reporter = new RunReporter(runs, reports);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  async function startRun(userText = 'hello'): Promise<string> {
    const user = await db
      .insertInto('users')
      .values({ display_name: 'u', access_key_hash: crypto.randomUUID(), revoked_at: null })
      .returning('id')
      .executeTakeFirstOrThrow();
    const conversation = await db
      .insertInto('conversations')
      .values({ user_id: user.id, ended_at: null })
      .returning('id')
      .executeTakeFirstOrThrow();
    const { run } = await runs.insert({
      userId: user.id,
      conversationId: conversation.id,
      clientMessageId: crypto.randomUUID(),
      userText,
    });
    return run.id;
  }

  async function endedRun(overrides: Partial<EndedRun> = {}, userText = 'hello'): Promise<string> {
    const id = await startRun(userText);
    await runs.updateToEnded(id, {
      status: 'completed',
      answer: 'done',
      result: 'succeeded',
      failureCode: null,
      siteHost: 'shop.example.com',
      replayIds: [],
      ...overrides,
    });
    return id;
  }

  it('[when]:a run used no browser, [then]:nothing is sent and the run stays unreported', async () => {
    const id = await endedRun({ siteHost: null });

    await reporter.report(id, null);

    expect(reports.starts).toEqual([]);
    expect(reports.results).toEqual([]);
    expect((await runs.findById(id))?.reportedAt).toBeNull();
  });

  it('[when]:a run is still active, [then]:nothing is sent', async () => {
    const id = await startRun();

    await reporter.report(id, 'session-1');

    expect(reports.starts).toEqual([]);
  });

  it('[when]:a run id is unknown, [then]:nothing is sent', async () => {
    await reporter.report(crypto.randomUUID(), null);

    expect(reports.starts).toEqual([]);
  });

  it('[when]:a completed run succeeded, [then]:a task is made with the host and session and the run is marked', async () => {
    const id = await endedRun();

    await reporter.report(id, 'session-1');

    expect(reports.starts).toEqual([
      { runId: id, host: 'shop.example.com', sessionId: 'session-1', startedAt: expect.any(Date) },
    ]);
    expect(reports.results).toEqual([
      {
        runId: id,
        taskId: 'task-1',
        result: 'succeeded',
        evidence: 'The agent finished the task and reported success.',
      },
    ]);
    const saved = await runs.findById(id);
    expect(saved?.kernelTaskId).toBe('task-1');
    expect(saved?.reportedAt).toBeInstanceOf(Date);
  });

  it.each([
    ['failed', 'The agent finished the task and reported that it could not complete it.'],
    ['unknown', 'The agent finished the task but could not confirm the outcome.'],
  ] as const)('[when]:a completed run result is %s, [then]:it reports its own result', async (result, evidence) => {
    const id = await endedRun({ result });

    await reporter.report(id, null);

    expect(reports.results[0]).toMatchObject({ result, evidence });
  });

  it('[when]:a run failed, [then]:it reports failed with the fixed text of its failure code', async () => {
    const id = await endedRun({ status: 'failed', result: 'failed', failureCode: 'time_limit' });

    await reporter.report(id, null);

    expect(reports.results[0]).toMatchObject({
      result: 'failed',
      evidence: 'The run failed: it reached its time limit.',
    });
  });

  it('[when]:a failed run has a failure code nobody knows, [then]:the text stays generic', async () => {
    const id = await endedRun({ status: 'failed', result: 'failed', failureCode: 'secret: user typed this' as never });

    await reporter.report(id, null);

    expect(reports.results[0]?.evidence).toBe('The run failed: an unexpected error.');
  });

  it('[when]:a run was cancelled, [then]:it reports unknown', async () => {
    const id = await endedRun({ status: 'cancelled', result: 'failed' });

    await reporter.report(id, null);

    expect(reports.results[0]).toMatchObject({
      result: 'unknown',
      evidence: 'The user cancelled the run before it finished.',
    });
  });

  it('[when]:a run was interrupted by a restart, [then]:it reports unknown', async () => {
    const id = await startRun();
    await db.updateTable('runs').set({ site_host: 'shop.example.com' }).where('id', '=', id).execute();
    await runs.updateUnfinishedToInterrupted();

    await reporter.report(id, null);

    expect(reports.results[0]).toMatchObject({
      result: 'unknown',
      evidence: 'The server restarted before the run finished.',
    });
  });

  it('[when]:a run has observations, [then]:each is reported in order with its symptom and host', async () => {
    const id = await endedRun();
    const at = new Date('2026-12-21T01:00:00Z');
    await db
      .insertInto('run_observations')
      .values([
        { run_id: id, n: 2, symptom: 'access_denied', host: 'shop.example.com', occurred_at: at },
        { run_id: id, n: 1, symptom: 'captcha', host: 'shop.example.com', occurred_at: at },
      ])
      .execute();

    await reporter.report(id, 'session-1');

    expect(reports.observations).toEqual([
      { runId: id, taskId: 'task-1', n: 1, symptom: 'captcha', host: 'shop.example.com', occurredAt: at },
      { runId: id, taskId: 'task-1', n: 2, symptom: 'access_denied', host: 'shop.example.com', occurredAt: at },
    ]);
  });

  it('[when]:a failed run with observations is reported with a signal, [then]:every Kernel call gets that signal', async () => {
    const id = await endedRun({ status: 'failed', result: 'failed', failureCode: 'time_limit' });
    await db
      .insertInto('run_observations')
      .values({ run_id: id, n: 1, symptom: 'captcha', host: 'shop.example.com', occurred_at: new Date() })
      .execute();
    const signal = new AbortController().signal;

    await reporter.report(id, 'session-1', signal);

    expect(reports.signals).toEqual({
      createTask: signal,
      reportObservation: signal,
      reportResult: signal,
      countBrowserEvents: signal,
    });
  });

  it('[when]:the result report fails after the task was made, [then]:the next report keeps the same task', async () => {
    const id = await endedRun();
    reports.failResult = new Error('kernel down');
    const warn = vi.spyOn(Logger.prototype, 'warn');

    await reporter.report(id, 'session-1');
    reports.failResult = null;
    await reporter.report(id, null);

    expect(warn).toHaveBeenCalledTimes(1);
    expect(reports.starts).toHaveLength(1);
    expect(reports.results).toEqual([expect.objectContaining({ taskId: 'task-1' })]);
    expect((await runs.findById(id))?.reportedAt).toBeInstanceOf(Date);
  });

  it('[when]:Kernel cannot make the task, [then]:report logs a warning, does not throw and leaves the run unreported', async () => {
    const id = await endedRun();
    reports.failStart = new Error('kernel down');
    const warn = vi.spyOn(Logger.prototype, 'warn');

    await expect(reporter.report(id, 'session-1')).resolves.toBeUndefined();

    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]?.[0])).toContain('kernel down');
    expect(await runs.findUnreported().then((list) => list.map((r) => r.id))).toContain(id);
  });

  it('[when]:a run was already reported, [then]:a second report writes nothing', async () => {
    const id = await endedRun();
    await reporter.report(id, null);

    await reporter.report(id, null);

    expect(reports.starts).toHaveLength(1);
    expect(reports.results).toHaveLength(1);
  });

  it('[when]:a run failed and its session is known, [then]:the browser event counts are logged', async () => {
    const id = await endedRun({ status: 'failed', result: 'failed', failureCode: 'kernel_unavailable' });
    const log = vi.spyOn(Logger.prototype, 'log');

    await reporter.report(id, 'session-1');

    expect(reports.counted).toEqual([{ sessionId: 'session-1', since: expect.any(Date) }]);
    expect(log).toHaveBeenCalledWith(expect.stringContaining('"net.error":2'));
  });

  it('[when]:a run succeeded, [then]:no browser event counts are read', async () => {
    const id = await endedRun();

    await reporter.report(id, 'session-1');

    expect(reports.counted).toEqual([]);
  });

  it('[when]:a failed run is reported again without a session, [then]:no browser event counts are read', async () => {
    const id = await endedRun({ status: 'failed', result: 'failed', failureCode: 'internal_error' });

    await reporter.report(id, null);

    expect(reports.counted).toEqual([]);
  });

  it('[when]:the request and answer hold personal text, [then]:no call to Kernel carries it', async () => {
    const id = await endedRun({ answer: 'ANSWER-Kim-010-1234-5678' }, 'REQUEST-password-hunter2');
    await db
      .insertInto('run_observations')
      .values({ run_id: id, n: 1, symptom: 'other', host: 'shop.example.com', occurred_at: new Date() })
      .execute();

    await reporter.report(id, 'session-1');

    const sent = reports.everything();
    expect(sent).not.toContain('hunter2');
    expect(sent).not.toContain('Kim');
    expect(sent).not.toContain('010-1234');
  });

  it('[when]:unreported runs exist, [then]:retryUnreported reports each once, without a session', async () => {
    const first = await endedRun();
    const second = await endedRun({ status: 'cancelled', result: 'unknown' });
    const noBrowser = await endedRun({ siteHost: null });

    await reporter.retryUnreported();

    const reported = reports.starts.map((s) => s.runId);
    expect(reported).toEqual(expect.arrayContaining([first, second]));
    expect(reported).not.toContain(noBrowser);
    expect(reports.starts.every((s) => s.sessionId === null)).toBe(true);
    const unreported = (await runs.findUnreported()).map((run) => run.id);
    expect(unreported).not.toContain(first);
    expect(unreported).not.toContain(second);
    expect(unreported).not.toContain(noBrowser);
  });
});
