import type { Kysely } from 'kysely';
import { RunAdapter } from '@/adapter/outbound/repository/run.adapter.js';
import { ConversationEventAdapter } from '@/adapter/outbound/repository/conversation-event.adapter.js';
import { ConversationAdapter } from '@/adapter/outbound/repository/conversation.adapter.js';
import type { Database } from '@/adapter/outbound/kysely/schema.js';
import { EventLog } from '@/application/service/conversation/event-log.js';
import { ImageStore } from '@/application/service/conversation/image-store.js';
import type { RunContext } from '@/application/service/run/run-context.js';
import { startTestDatabase } from '../../../__support__/test-database.js';
import { unusedTexts } from '../../../__support__/agent-texts.js';
import { putImage } from '../../../__support__/put-image.js';

describe('EventLog', () => {
  let db: Kysely<Database>;
  let stop: () => Promise<void>;
  beforeAll(async () => {
    ({ db, stop } = await startTestDatabase());
  }, 90_000);

  afterAll(async () => {
    await stop();
  });

  let conversations: ConversationAdapter;
  let images: ImageStore;
  let log: EventLog;

  beforeEach(() => {
    conversations = new ConversationAdapter(db);
    images = new ImageStore();
    log = new EventLog(new ConversationEventAdapter(db), new RunAdapter(db), images);
  });

  async function seedUser(): Promise<string> {
    const user = await db
      .insertInto('users')
      .values({ display_name: 'u', access_key_hash: crypto.randomUUID(), revoked_at: null })
      .returning('id')
      .executeTakeFirstOrThrow();
    return user.id;
  }

  async function seedRun(): Promise<RunContext> {
    const userId = await seedUser();
    const conversationId = await conversations.insertByUserId(userId);
    const run = await db
      .insertInto('runs')
      .values({
        conversation_id: conversationId,
        user_id: userId,
        client_message_id: crypto.randomUUID(),
        user_text: 'hi',
        answer: null,
        status: 'running',
        result: null,
        failure_code: null,
        site_host: null,
        kernel_task_id: null,
        reported_at: null,
        ended_at: null,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    return {
      runId: run.id,
      conversationId,
      userId,
      permissionLevel: 'ask_every_time',
      userText: 'hi',
      today: '2026-12-21',
      history: [],
      signal: new AbortController().signal,
      texts: unusedTexts,
    };
  }

  async function appendMany(conversationId: string, count: number): Promise<void> {
    for (let done = 0; done < count; done += 20) {
      const batch = Math.min(20, count - done);
      await Promise.all(Array.from({ length: batch }, (_, i) => log.append(conversationId, 'notice', { n: done + i })));
    }
  }

  it('[when]:20 writers append at once, [then]:seq runs 1 to 20 with no gap and the log reads back in that order', async () => {
    const run = await seedRun();

    await Promise.all(
      Array.from({ length: 20 }, (_, i) => log.append(run.conversationId, 'step', { runId: run.runId, text: `s${i}` })),
    );

    const events = await log.after(run.conversationId, 0);
    expect(events.map((e) => e.seq)).toEqual(Array.from({ length: 20 }, (_, i) => i + 1));
    expect((await conversations.findByIdAndUserId(run.conversationId, run.userId))?.lastEventSeq).toBe(20);
  });

  it('[when]:events are read after 0, after the last and past the end, [then]:all, none and none come back', async () => {
    const run = await seedRun();
    await log.append(run.conversationId, 'user_message', { text: 'a' });
    await log.append(run.conversationId, 'run_started', { runId: run.runId });

    const all = await log.after(run.conversationId, 0);
    expect(all).toMatchObject([
      { seq: 1, type: 'user_message', payload: { text: 'a' } },
      { seq: 2, type: 'run_started', payload: { runId: run.runId } },
    ]);
    expect(await log.after(run.conversationId, 1)).toMatchObject([{ seq: 2 }]);
    expect(await log.after(run.conversationId, 2)).toEqual([]);
    expect(await log.after(run.conversationId, 99)).toEqual([]);
  });

  it('[when]:an event is read, [then]:its createdAt is a date string', async () => {
    const run = await seedRun();
    await log.append(run.conversationId, 'user_message', { text: 'a' });

    const [event] = await log.after(run.conversationId, 0);

    const createdAt = Date.parse(event?.createdAt ?? '');
    expect(typeof event?.createdAt).toBe('string');
    expect(Number.isNaN(createdAt)).toBe(false);
  });

  it('[when]:more than 200 events exist, [then]:a read returns the first 200 and the rest is read after it', async () => {
    const run = await seedRun();
    await appendMany(run.conversationId, 205);

    const page = await log.after(run.conversationId, 0);
    expect(page).toHaveLength(200);
    expect(page[0]?.seq).toBe(1);
    expect(page[199]?.seq).toBe(200);
    expect((await log.after(run.conversationId, 200)).map((e) => e.seq)).toEqual([201, 202, 203, 204, 205]);
  }, 30_000);

  it('[when]:an image is sent, [then]:the log holds an image event with an id that serves the bytes and no base64', async () => {
    const run = await seedRun();
    const png = Buffer.from('png-bytes');

    await log.image(run, png.toString('base64'), 'cap');

    const [event] = await log.after(run.conversationId, 0);
    expect(event?.type).toBe('image');
    const payload = event?.payload as { runId: string; imageId: string; caption: string };
    expect(payload).toEqual({ runId: run.runId, imageId: expect.any(String), caption: 'cap' });
    expect(images.get(run.conversationId, payload.imageId)).toEqual(png);
  });

  it('[when]:step and notice are called, [then]:events carry their payloads', async () => {
    const run = await seedRun();

    await log.step(run, 'one');
    await log.notice(run, 'two');

    const events = await log.after(run.conversationId, 0);
    expect(events.map((e) => [e.type, e.payload])).toEqual([
      ['step', { runId: run.runId, text: 'one' }],
      ['notice', { runId: run.runId, text: 'two' }],
    ]);
  });

  it('[when]:two observations are made at once, [then]:they count 1, 2', async () => {
    const run = await seedRun();

    await Promise.all([log.observe(run, 'a.example', 'captcha'), log.observe(run, 'b.example', 'rate_limited')]);

    const rows = await db
      .selectFrom('run_observations')
      .select(['n', 'host', 'symptom'])
      .where('run_id', '=', run.runId)
      .orderBy('n')
      .execute();
    expect(rows.map((r) => r.n)).toEqual([1, 2]);
    expect(rows.map((r) => r.host).sort()).toEqual(['a.example', 'b.example']);
  });

  it('[when]:another user asks for a conversation, [then]:it is not found, and the owner finds it', async () => {
    const run = await seedRun();
    const stranger = await seedUser();

    expect(await conversations.findByIdAndUserId(run.conversationId, stranger)).toBeNull();
    expect(await conversations.findByIdAndUserId(run.conversationId, run.userId)).toMatchObject({
      id: run.conversationId,
      userId: run.userId,
      lastEventSeq: 0,
      endedAt: null,
    });
  });

  it('[when]:a conversation is deleted, [then]:it is gone with its events', async () => {
    const run = await seedRun();
    await log.append(run.conversationId, 'notice', {});

    await conversations.deleteById(run.conversationId);

    expect(await conversations.findByIdAndUserId(run.conversationId, run.userId)).toBeNull();
    expect(await log.after(run.conversationId, 0)).toEqual([]);
  });

  it('[when]:a conversation does not exist, [then]:append fails instead of inventing a number', async () => {
    const missing = crypto.randomUUID();

    await expect(log.append(missing, 'notice', {})).rejects.toThrow(/not found/);
  });
});

describe('ImageStore', () => {
  it('[when]:the 21st image is stored, [then]:the first is dropped and the other 20 stay', () => {
    const store = new ImageStore();
    const ids = Array.from({ length: 21 }, (_, i) => putImage(store, 'c1', Buffer.from(`img${i}`)));

    expect(store.get('c1', ids[0] as string)).toBeNull();
    const kept = ids.slice(1).map((id) => store.get('c1', id));
    expect(kept).toEqual(Array.from({ length: 20 }, (_, i) => Buffer.from(`img${i + 1}`)));
  });

  it('[when]:an unknown id or another conversation is asked, [then]:null comes back', () => {
    const store = new ImageStore();
    const id = putImage(store, 'c1', Buffer.from('x'));

    expect(store.get('c1', 'nope')).toBeNull();
    expect(store.get('c2', id)).toBeNull();
  });

  it('[when]:a conversation ends, [then]:all its images are dropped and another conversation keeps its own', () => {
    const store = new ImageStore();
    const a = putImage(store, 'c1', Buffer.from('a'));
    const b = putImage(store, 'c2', Buffer.from('b'));

    store.dropConversation('c1');

    expect(store.get('c1', a)).toBeNull();
    expect(store.get('c2', b)).toEqual(Buffer.from('b'));
  });

  it('[when]:conversations fill their own 20, [then]:one does not push out the other', () => {
    const store = new ImageStore();
    const first = putImage(store, 'c1', Buffer.from('a'));
    Array.from({ length: 20 }, () => putImage(store, 'c2', Buffer.from('b')));

    expect(store.get('c1', first)).toEqual(Buffer.from('a'));
  });
});
