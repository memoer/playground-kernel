import { KernelClientFactory } from '@/adapter/outbound/kernel/kernel-client.js';
import { KernelReports } from '@/adapter/outbound/kernel/kernel-reports.js';
import type { TaskObservation } from '@/application/port/outbound/task-report.port.js';
import { SettingsModule } from '@/settings.js';
import { StubKernel } from '../../../__support__/stub-kernel.js';

const TASKS = '/tasks';
const REPORTS = '/reports';
const startedAt = new Date('2026-12-21T01:02:03.000Z');

const idempotencyKey = (request: { headers: Record<string, unknown> } | undefined): unknown =>
  request?.headers['idempotency-key'];

describe('KernelReports', () => {
  const stub = new StubKernel();

  beforeAll(async () => {
    await stub.start();
  });
  afterAll(async () => {
    await stub.stop();
  });

  let reports: KernelReports;

  beforeEach(() => {
    stub.reset();
    const settings = SettingsModule.read({
      APP_ENV: 'staging',
      DATABASE_URL: 'postgres://unused',
      KERNEL_API_KEY: 'key-1',
      KERNEL_PROJECT_ID: 'project-1',
    });
    reports = new KernelReports(KernelClientFactory.create(settings, stub.baseURL));
  });

  describe('createTask', () => {
    it('[when]:a run has a session, [then]:sends the exact task body with the task key and returns the id', async () => {
      stub.on('POST', TASKS, { status: 200, body: { id: 'task-1' } });

      const taskId = await reports.createTask({ runId: 'r1', host: 'shop.example.kr', sessionId: 'sess-1', startedAt });

      expect(taskId).toBe('task-1');
      const request = stub.called('POST', TASKS)[0];
      expect(request?.body).toEqual({
        description: 'Browser task on shop.example.kr',
        target_website: 'shop.example.kr',
        metadata: { run_id: 'r1' },
        session_ids: ['sess-1'],
        started_at: '2026-12-21T01:02:03.000Z',
      });
      expect(idempotencyKey(request)).toBe('run-r1-task');
    });

    it('[when]:a run has no session, [then]:leaves session_ids out', async () => {
      stub.on('POST', TASKS, { status: 200, body: { id: 'task-1' } });

      await reports.createTask({ runId: 'r1', host: 'shop.example.kr', sessionId: null, startedAt });

      expect(stub.called('POST', TASKS)[0]?.body).not.toHaveProperty('session_ids');
    });

    it('[when]:Kernel refuses, [then]:the error reaches the caller', async () => {
      stub.on('POST', TASKS, { status: 400, body: { message: 'bad' } });

      await expect(
        reports.createTask({ runId: 'r1', host: 'shop.example.kr', sessionId: null, startedAt }),
      ).rejects.toThrow();
    });
  });

  describe('reportResult', () => {
    it('[when]:a result is reported, [then]:sends the exact report body with the result key', async () => {
      stub.on('POST', REPORTS, { status: 200, body: { id: 'rep-1' } });

      await reports.reportResult({
        runId: 'r1',
        taskId: 'task-1',
        result: 'failed',
        evidence: 'The run failed: it reached its time limit.',
      });

      const request = stub.called('POST', REPORTS)[0];
      expect(request?.body).toEqual({
        task_id: 'task-1',
        type: 'task.result',
        data: { result: 'failed', evidence: 'The run failed: it reached its time limit.' },
      });
      expect(idempotencyKey(request)).toBe('run-r1-result');
    });

    it('[when]:the same result is sent twice, [then]:both calls carry the same key', async () => {
      stub.on('POST', REPORTS, { status: 200, body: { id: 'rep-1' } });
      const result = { runId: 'r1', taskId: 'task-1', result: 'succeeded' as const, evidence: 'done' };

      await reports.reportResult(result);
      await reports.reportResult(result);

      expect(stub.called('POST', REPORTS).map(idempotencyKey)).toEqual(['run-r1-result', 'run-r1-result']);
    });
  });

  describe('reportObservation', () => {
    const observation = (overrides: Partial<TaskObservation> = {}): TaskObservation => ({
      runId: 'r1',
      taskId: 'task-1',
      n: 2,
      symptom: 'captcha',
      host: 'shop.example.kr',
      occurredAt: new Date('2026-12-21T01:05:00.000Z'),
      ...overrides,
    });

    it('[when]:an observation is reported, [then]:sends the exact report body with the numbered key', async () => {
      stub.on('POST', REPORTS, { status: 200, body: { id: 'rep-1' } });

      await reports.reportObservation(observation());

      const request = stub.called('POST', REPORTS)[0];
      expect(request?.body).toEqual({
        task_id: 'task-1',
        type: 'bot_detection.observation',
        occurred_at: '2026-12-21T01:05:00.000Z',
        data: {
          symptom: 'captcha',
          attempted_action: 'Work on the user task in the browser',
          observation: 'A captcha challenge appeared on shop.example.kr.',
        },
      });
      expect(idempotencyKey(request)).toBe('run-r1-observation-2');
    });

    it.each([
      ['access_denied', 'The site shop.example.kr denied access.'],
      ['rate_limited', 'The site shop.example.kr limited the request rate.'],
      ['other', 'The site shop.example.kr showed an unexplained block.'],
    ] as const)(
      '[when]:the symptom is %s, [then]:sends a fixed sentence with only the host varying',
      async (symptom, text) => {
        stub.on('POST', REPORTS, { status: 200, body: { id: 'rep-1' } });

        await reports.reportObservation(observation({ symptom }));

        const body = stub.called('POST', REPORTS)[0]?.body as { data: { observation: string } };
        expect(body.data.observation).toBe(text);
      },
    );
  });

  describe('countBrowserEvents', () => {
    const eventsPath = '/browsers/sess-1/telemetry/events';
    const page = (types: string[], next: number | null): Parameters<StubKernel['on']>[2] => ({
      status: 200,
      body: types.map((type, index) => ({
        seq: index,
        event: { type, category: 'page', ts: 1, source: {}, data: { url: 'https://secret.example/?token=abc' } },
      })),
      headers: { 'x-has-more': next === null ? 'false' : 'true', 'x-next-offset': String(next ?? 0) },
    });

    it('[when]:events span several pages, [then]:counts every page by type and returns no event data', async () => {
      stub.on(
        'GET',
        eventsPath,
        page(['page_load', 'page_crashed'], 2),
        page(['page_load'], 3),
        page(['api_call'], null),
      );

      const counts = await reports.countBrowserEvents('sess-1', startedAt);

      expect(counts).toEqual({ page_load: 2, page_crashed: 1, api_call: 1 });
      expect(JSON.stringify(counts)).not.toContain('secret');
      expect(stub.called('GET', eventsPath)).toHaveLength(3);
    });

    it('[when]:counting, [then]:asks for events since the given time', async () => {
      stub.on('GET', eventsPath, page([], null));

      await reports.countBrowserEvents('sess-1', startedAt);

      const query = new URLSearchParams(stub.called('GET', eventsPath)[0]?.query);
      expect(query.get('since')).toBe('2026-12-21T01:02:03.000Z');
    });

    it('[when]:there are no events, [then]:returns an empty record', async () => {
      stub.on('GET', eventsPath, page([], null));

      expect(await reports.countBrowserEvents('sess-1', startedAt)).toEqual({});
    });
  });
  describe('the shutdown signal', () => {
    it.each([
      [
        'createTask',
        'POST',
        TASKS,
        (signal: AbortSignal) => reports.createTask({ runId: 'r1', host: 'h', sessionId: null, startedAt }, signal),
      ],
      [
        'reportResult',
        'POST',
        REPORTS,
        (signal: AbortSignal) =>
          reports.reportResult({ runId: 'r1', taskId: 't', result: 'failed', evidence: 'e' }, signal),
      ],
      [
        'reportObservation',
        'POST',
        REPORTS,
        (signal: AbortSignal) =>
          reports.reportObservation(
            { runId: 'r1', taskId: 't', n: 1, symptom: 'other', host: 'h', occurredAt: startedAt },
            signal,
          ),
      ],
      [
        'countBrowserEvents',
        'GET',
        '/browsers/sess-1/telemetry/events',
        (signal: AbortSignal) => reports.countBrowserEvents('sess-1', startedAt, signal),
      ],
    ] as const)(
      '[when]:the signal aborts during %s, [then]:the call rejects at once',
      async (_name, method, path, call) => {
        stub.on(method, path, 'hang');
        const controller = new AbortController();
        const calling = call(controller.signal);
        setTimeout(() => controller.abort(), 50);

        await expect(calling).rejects.toThrow('Request was aborted.');
      },
    );
  });
});
