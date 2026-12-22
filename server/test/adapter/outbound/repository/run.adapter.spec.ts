import type { Kysely } from 'kysely';
import { RunAdapter } from '@/adapter/outbound/repository/run.adapter.js';
import type { Database } from '@/adapter/outbound/kysely/schema.js';
import type { EndedRun, NewRun } from '@/application/port/outbound/run.port.js';
import { startTestDatabase } from '../../../__support__/test-database.js';

describe('RunAdapter', () => {
  let db: Kysely<Database>;
  let stop: () => Promise<void>;
  let adapter: RunAdapter;

  beforeAll(async () => {
    ({ db, stop } = await startTestDatabase());
    adapter = new RunAdapter(db);
  }, 90_000);

  afterAll(async () => {
    await stop();
  });

  async function seedConversation(): Promise<{ userId: string; conversationId: string }> {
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
    return { userId: user.id, conversationId: conversation.id };
  }

  function message(
    seed: { userId: string; conversationId: string },
    clientMessageId: string = crypto.randomUUID(),
  ): NewRun {
    return { ...seed, clientMessageId, userText: 'hello' };
  }

  const ended: EndedRun = {
    status: 'completed',
    answer: 'done',
    result: 'succeeded',
    failureCode: null,
    siteHost: 'example.com',
    replayIds: ['r1'],
  };

  it('[when]:a user has no active run, [then]:insert starts a running run', async () => {
    const seed = await seedConversation();

    const insertion = await adapter.insert(message(seed));

    expect(insertion.kind).toBe('started');
    expect(insertion.run).toMatchObject({ status: 'running', userId: seed.userId, answer: null, replayIds: [] });
  });

  it('[when]:the same clientMessageId arrives again, [then]:insert answers with the existing run', async () => {
    const seed = await seedConversation();
    const first = await adapter.insert(message(seed, 'm1'));

    const again = await adapter.insert(message(seed, 'm1'));

    expect(again.kind).toBe('repeated');
    expect(again.run.id).toBe(first.run.id);
  });

  it('[when]:the same clientMessageId repeats after its run ended, [then]:insert still answers with that run', async () => {
    const seed = await seedConversation();
    const first = await adapter.insert(message(seed, 'm1'));
    await adapter.updateToEnded(first.run.id, ended);

    const again = await adapter.insert(message(seed, 'm1'));

    expect(again).toMatchObject({ kind: 'repeated', run: { id: first.run.id, status: 'completed' } });
  });

  it('[when]:another message arrives while a run is active, [then]:insert answers busy with the running run', async () => {
    const seed = await seedConversation();
    const first = await adapter.insert(message(seed));

    const second = await adapter.insert(message(seed));

    expect(second).toMatchObject({ kind: 'busy', run: { id: first.run.id, conversationId: seed.conversationId } });
  });

  it('[when]:two different messages arrive together, [then]:exactly one run starts', async () => {
    const seed = await seedConversation();

    const results = await Promise.all(Array.from({ length: 5 }, () => adapter.insert(message(seed))));

    expect(results.filter((r) => r.kind === 'started')).toHaveLength(1);
    expect(results.filter((r) => r.kind === 'busy')).toHaveLength(4);
  });

  it('[when]:the same message arrives twice together, [then]:one starts and the other is a repeat', async () => {
    const seed = await seedConversation();

    const twin = message(seed, 'm1');

    const results = await Promise.all([adapter.insert(twin), adapter.insert(twin)]);

    expect(results.map((r) => r.kind).sort()).toEqual(['repeated', 'started']);
    expect(results[0]?.run.id).toBe(results[1]?.run.id);
  });

  it('[when]:the active run ended, [then]:the user can start another and findActiveByUserId sees it', async () => {
    const seed = await seedConversation();
    const first = await adapter.insert(message(seed));
    await adapter.updateToEnded(first.run.id, ended);

    const second = await adapter.insert(message(seed));

    expect(second.kind).toBe('started');
    expect((await adapter.findActiveByUserId(seed.userId))?.id).toBe(second.run.id);
  });

  it('[when]:a run is flipped to waiting, [then]:findActiveByUserId shows waiting_for_user', async () => {
    const seed = await seedConversation();
    const { run } = await adapter.insert(message(seed));

    await adapter.updateStatus(run.id, 'waiting_for_user');

    expect((await adapter.findActiveByUserId(seed.userId))?.status).toBe('waiting_for_user');
  });

  it('[when]:a waiting run is flipped back, [then]:findActiveByUserId shows running', async () => {
    const seed = await seedConversation();
    const { run } = await adapter.insert(message(seed));
    await adapter.updateStatus(run.id, 'waiting_for_user');

    await adapter.updateStatus(run.id, 'running');

    expect((await adapter.findActiveByUserId(seed.userId))?.status).toBe('running');
  });

  it('[when]:a run already ended, [then]:updateStatus and a second updateToEnded change nothing', async () => {
    const seed = await seedConversation();
    const { run } = await adapter.insert(message(seed));
    await adapter.updateToEnded(run.id, ended);

    const flipped = await adapter.updateStatus(run.id, 'running');
    const endedAgain = await adapter.updateToEnded(run.id, { ...ended, status: 'failed', answer: 'x' });

    expect([flipped, endedAgain]).toEqual([false, false]);
    expect(await adapter.findById(run.id)).toMatchObject({ status: 'completed', answer: 'done' });
  });

  it('[when]:a run ends, [then]:answer, result, failure code, host, replay ids and end time are saved', async () => {
    const seed = await seedConversation();
    const { run } = await adapter.insert(message(seed));

    await adapter.updateToEnded(run.id, { ...ended, status: 'failed', result: 'failed', failureCode: 'time_limit' });

    const saved = await adapter.findById(run.id);
    expect(saved).toMatchObject({
      status: 'failed',
      answer: 'done',
      result: 'failed',
      failureCode: 'time_limit',
      siteHost: 'example.com',
      replayIds: ['r1'],
    });
    expect(saved?.endedAt).toBeInstanceOf(Date);
  });

  it('[when]:the server restarts, [then]:only unfinished runs become interrupted', async () => {
    const running = await seedConversation();
    const waiting = await seedConversation();
    const a = await adapter.insert(message(running));
    const b = await adapter.insert(message(waiting));
    await adapter.updateStatus(b.run.id, 'waiting_for_user');
    const done = await seedConversation();
    const c = await adapter.insert(message(done));
    await adapter.updateToEnded(c.run.id, ended);

    const interrupted = await adapter.updateUnfinishedToInterrupted();

    expect(interrupted.map((run) => run.id)).toEqual(expect.arrayContaining([a.run.id, b.run.id]));
    expect(interrupted.map((run) => run.id)).not.toContain(c.run.id);
    expect(await adapter.findById(a.run.id)).toMatchObject({ status: 'interrupted', failureCode: 'server_restarted' });
    expect((await adapter.findById(b.run.id))?.status).toBe('interrupted');
    expect((await adapter.findById(c.run.id))?.status).toBe('completed');
  });

  it('[when]:a conversation has runs, [then]:history lists answered exchanges oldest first', async () => {
    const seed = await seedConversation();
    const first = await adapter.insert({ ...message(seed), userText: 'one' });
    await adapter.updateToEnded(first.run.id, { ...ended, answer: 'a1' });
    const failed = await adapter.insert({ ...message(seed), userText: 'two' });
    await adapter.updateToEnded(failed.run.id, { ...ended, status: 'cancelled', answer: '' });
    const third = await adapter.insert({ ...message(seed), userText: 'three' });
    await adapter.updateToEnded(third.run.id, { ...ended, answer: 'a3' });
    await adapter.insert({ ...message(seed), userText: 'four' });

    const history = await adapter.findHistoryByConversationId(seed.conversationId);

    expect(history).toEqual([
      { userText: 'one', answer: 'a1' },
      { userText: 'three', answer: 'a3' },
    ]);
  });

  it('[when]:runs are unreported, [then]:findUnreported lists only ended runs with a host and no report', async () => {
    const seed = await seedConversation();
    const withHost = await adapter.insert(message(seed));
    await adapter.updateToEnded(withHost.run.id, ended);
    const noHost = await adapter.insert(message(seed));
    await adapter.updateToEnded(noHost.run.id, { ...ended, siteHost: null });
    const reported = await adapter.insert(message(seed));
    await adapter.updateToEnded(reported.run.id, ended);
    await adapter.markReported(reported.run.id);
    const active = await adapter.insert(message(seed));

    const ids = (await adapter.findUnreported()).map((r) => r.id);

    expect(ids).toContain(withHost.run.id);
    expect(ids).not.toContain(noHost.run.id);
    expect(ids).not.toContain(reported.run.id);
    expect(ids).not.toContain(active.run.id);
  });

  it('[when]:a task id is saved, [then]:findById returns it', async () => {
    const seed = await seedConversation();
    const { run } = await adapter.insert(message(seed));

    await adapter.attachKernelTask(run.id, 'task-1');

    expect((await adapter.findById(run.id))?.kernelTaskId).toBe('task-1');
  });

  it('[when]:observations are stored out of order, [then]:they come back in order', async () => {
    const seed = await seedConversation();
    const { run } = await adapter.insert(message(seed));
    const at = new Date('2026-12-21T01:00:00Z');
    await db
      .insertInto('run_observations')
      .values([
        { run_id: run.id, n: 2, symptom: 'other', host: 'b.com', occurred_at: at },
        { run_id: run.id, n: 1, symptom: 'captcha', host: 'a.com', occurred_at: at },
      ])
      .execute();

    expect(await adapter.findObservationsByRunId(run.id)).toEqual([
      { n: 1, symptom: 'captcha', host: 'a.com', occurredAt: at },
      { n: 2, symptom: 'other', host: 'b.com', occurredAt: at },
    ]);
  });

  it('[when]:observations are recorded at the same time, [then]:the run numbers them 1, 2', async () => {
    const seed = await seedConversation();
    const { run } = await adapter.insert(message(seed));

    await Promise.all([
      adapter.recordObservation(run.id, 'a.example', 'captcha'),
      adapter.recordObservation(run.id, 'b.example', 'rate_limited'),
    ]);

    const observations = await adapter.findObservationsByRunId(run.id);
    expect(observations.map((o) => o.n)).toEqual([1, 2]);
    expect(observations.map((o) => o.host).sort()).toEqual(['a.example', 'b.example']);
  });
});
