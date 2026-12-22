import { Logger } from '@nestjs/common';
import type { Kysely } from 'kysely';
import type { Database } from '@/adapter/outbound/kysely/schema.js';
import { ConversationEventAdapter } from '@/adapter/outbound/repository/conversation-event.adapter.js';
import { ConversationAdapter } from '@/adapter/outbound/repository/conversation.adapter.js';
import { QuestionAdapter } from '@/adapter/outbound/repository/question.adapter.js';
import { RunAdapter } from '@/adapter/outbound/repository/run.adapter.js';
import { QuestionExpiredError, type NewQuestion, type UserAnswer } from '@/application/service/agent/collaborators.js';
import { EventLog } from '@/application/service/conversation/event-log.js';
import { ImageStore } from '@/application/service/conversation/image-store.js';
import { InvalidAnswerError } from '@/application/service/conversation/invalid-answer-error.js';
import { QuestionAlreadyAnsweredError } from '@/application/service/conversation/question-already-answered-error.js';
import { QuestionDesk } from '@/application/service/conversation/question-desk.js';
import { QuestionNotFoundError } from '@/application/service/conversation/question-not-found-error.js';
import { RunCancelledError } from '@/application/service/run/run-cancelled-error.js';
import type { RunContext } from '@/application/service/run/run-context.js';
import { startTestDatabase } from '../../../__support__/test-database.js';
import { unusedTexts } from '../../../__support__/agent-texts.js';

const TEN_MINUTES = 10 * 60 * 1000;

describe('QuestionDesk', () => {
  let db: Kysely<Database>;
  let stop: () => Promise<void>;
  beforeAll(async () => {
    ({ db, stop } = await startTestDatabase());
  }, 90_000);

  afterAll(async () => {
    await stop();
  });

  let now: Date;
  let runs: RunAdapter;
  let log: EventLog;
  let desk: QuestionDesk;

  beforeEach(() => {
    now = new Date('2026-12-21T09:00:00.000Z');
    runs = new RunAdapter(db);
    log = new EventLog(new ConversationEventAdapter(db), new RunAdapter(db), new ImageStore());
    desk = new QuestionDesk(new QuestionAdapter(db), runs, log, () => now);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  async function seedRun(): Promise<{ run: RunContext; abort: () => void }> {
    const user = await db
      .insertInto('users')
      .values({ display_name: 'u', access_key_hash: crypto.randomUUID(), revoked_at: null })
      .returning('id')
      .executeTakeFirstOrThrow();
    const conversationId = await new ConversationAdapter(db).insertByUserId(user.id);
    const row = await db
      .insertInto('runs')
      .values({
        conversation_id: conversationId,
        user_id: user.id,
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
    const controller = new AbortController();
    return {
      run: {
        runId: row.id,
        conversationId,
        userId: user.id,
        permissionLevel: 'ask_every_time',
        userText: 'hi',
        today: '2026-12-21',
        history: [],
        signal: controller.signal,
        texts: unusedTexts,
      },
      abort: () => controller.abort(),
    };
  }

  const approve: NewQuestion = {
    kind: 'approve_action',
    text: '결제할까요?',
    options: [
      { id: 'approve', label: '승인' },
      { id: 'reject', label: '거절' },
    ],
  };

  async function events(run: RunContext): Promise<{ type: string; payload: Record<string, unknown> }[]> {
    return (await log.after(run.conversationId, 0)) as { type: string; payload: Record<string, unknown> }[];
  }

  async function opened(run: RunContext): Promise<{ id: string; hasLink: boolean }> {
    await vi.waitFor(async () => expect((await events(run)).map((e) => e.type)).toContain('question_asked'));
    const asked = (await events(run)).find((e) => e.type === 'question_asked');
    return asked?.payload.question as { id: string; hasLink: boolean };
  }

  async function runStatus(run: RunContext): Promise<string | undefined> {
    return (await runs.findById(run.runId))?.status;
  }

  async function settled<T>(promise: Promise<T>): Promise<{ value?: T; error?: unknown }> {
    return promise.then(
      (value) => ({ value }),
      (error: unknown) => ({ error }),
    );
  }

  it('[when]:a question is open, [then]:the run waits for the user', async () => {
    const { run } = await seedRun();
    void desk.ask(run, approve);
    await opened(run);

    const status = await runStatus(run);

    expect(status).toBe('waiting_for_user');
  });

  it('[when]:the user answers an open question, [then]:the waiting run gets that answer and runs on', async () => {
    const { run } = await seedRun();
    const waiting = desk.ask(run, approve);
    const question = await opened(run);

    await desk.answer(run.userId, run.conversationId, question.id, { optionId: 'approve' });

    expect(await waiting).toEqual({ optionId: 'approve' });
    expect(await runStatus(run)).toBe('running');
  });

  it('[when]:the user answers an open question, [then]:the close is logged', async () => {
    const { run } = await seedRun();
    const waiting = desk.ask(run, approve);
    const question = await opened(run);

    await desk.answer(run.userId, run.conversationId, question.id, { optionId: 'approve' });

    await waiting;
    const closed = (await events(run)).filter((e) => e.type === 'question_closed');
    expect(closed.map((e) => e.payload)).toEqual([
      { questionId: question.id, status: 'answered', optionId: 'approve' },
    ]);
  });

  it('[when]:the run status update fails after the answer was recorded, [then]:the answer call succeeds and the close is still logged', async () => {
    const { run } = await seedRun();
    const waiting = desk.ask(run, approve);
    const question = await opened(run);
    vi.spyOn(runs, 'updateStatus').mockRejectedValueOnce(new Error('database blinked'));
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);

    await expect(
      desk.answer(run.userId, run.conversationId, question.id, { optionId: 'approve' }),
    ).resolves.toBeUndefined();

    expect(await waiting).toEqual({ optionId: 'approve' });
    const closed = (await events(run)).filter((e) => e.type === 'question_closed');
    expect(closed.map((e) => e.payload)).toEqual([
      { questionId: question.id, status: 'answered', optionId: 'approve' },
    ]);
    expect(warn.mock.calls.some(([message]) => String(message).includes(run.runId))).toBe(true);
    warn.mockRestore();
  });

  const confirmSite: NewQuestion = {
    kind: 'confirm_site',
    text: '이 사이트가 맞나요?',
    options: [
      { id: 'yes', label: '맞아요' },
      { id: 'no', label: '아니요' },
    ],
    allowsText: true,
  };

  it('[when]:the same answer comes again, [then]:it is accepted and the close is logged once', async () => {
    const { run } = await seedRun();
    const waiting = desk.ask(run, confirmSite);
    const question = await opened(run);
    const answer: UserAnswer = { optionId: 'no', text: 'https://www.naver.com' };

    await desk.answer(run.userId, run.conversationId, question.id, answer);
    await expect(desk.answer(run.userId, run.conversationId, question.id, answer)).resolves.toBeUndefined();

    expect(await waiting).toEqual(answer);
    expect((await events(run)).filter((e) => e.type === 'question_closed')).toHaveLength(1);
  });

  it('[when]:the user answers with text, [then]:the close event carries the trimmed text', async () => {
    const { run } = await seedRun();
    const waiting = desk.ask(run, confirmSite);
    const question = await opened(run);

    await desk.answer(run.userId, run.conversationId, question.id, {
      optionId: 'no',
      text: '  https://www.naver.com ',
    });

    await waiting;
    const closed = (await events(run)).filter((e) => e.type === 'question_closed');
    expect(closed.map((e) => e.payload)).toStrictEqual([
      { questionId: question.id, status: 'answered', optionId: 'no', text: 'https://www.naver.com' },
    ]);
  });

  it('[when]:the user answers with an option only, [then]:the close event has no text key', async () => {
    const { run } = await seedRun();
    const waiting = desk.ask(run, confirmSite);
    const question = await opened(run);

    await desk.answer(run.userId, run.conversationId, question.id, { optionId: 'yes' });

    await waiting;
    const closed = (await events(run)).filter((e) => e.type === 'question_closed');
    expect(closed.map((e) => e.payload)).toStrictEqual([
      { questionId: question.id, status: 'answered', optionId: 'yes' },
    ]);
  });

  it('[when]:a different second answer comes, [then]:it is refused and the run keeps the first', async () => {
    const { run } = await seedRun();
    const waiting = desk.ask(run, approve);
    const question = await opened(run);
    await desk.answer(run.userId, run.conversationId, question.id, { optionId: 'approve' });

    await expect(
      desk.answer(run.userId, run.conversationId, question.id, { optionId: 'reject' }),
    ).rejects.toBeInstanceOf(QuestionAlreadyAnsweredError);

    expect(await waiting).toEqual({ optionId: 'approve' });
  });

  it('[when]:an option that is not offered is answered, [then]:it is refused and the question stays open', async () => {
    const { run } = await seedRun();
    void desk.ask(run, approve);
    const question = await opened(run);

    await expect(
      desk.answer(run.userId, run.conversationId, question.id, { optionId: 'maybe' }),
    ).rejects.toBeInstanceOf(InvalidAnswerError);

    expect(await runStatus(run)).toBe('waiting_for_user');
  });

  it('[when]:a valid answer follows a refused one, [then]:the run gets the valid answer', async () => {
    const { run } = await seedRun();
    const waiting = desk.ask(run, approve);
    const question = await opened(run);
    await desk.answer(run.userId, run.conversationId, question.id, { optionId: 'maybe' }).catch(() => undefined);

    await desk.answer(run.userId, run.conversationId, question.id, { optionId: 'reject' });

    expect(await waiting).toEqual({ optionId: 'reject' });
  });

  it('[when]:text is sent where none is allowed, [then]:it is refused', async () => {
    const { run } = await seedRun();
    void desk.ask(run, approve);
    const question = await opened(run);

    await expect(
      desk.answer(run.userId, run.conversationId, question.id, { optionId: 'approve', text: 'hello' }),
    ).rejects.toBeInstanceOf(InvalidAnswerError);
  });

  it('[when]:the text is empty after trimming, [then]:it is refused', async () => {
    const { run } = await seedRun();
    void desk.ask(run, confirmSite);
    const question = await opened(run);

    await expect(
      desk.answer(run.userId, run.conversationId, question.id, { optionId: 'no', text: '   ' }),
    ).rejects.toBeInstanceOf(InvalidAnswerError);
  });

  it('[when]:the question is answered after its 10 minutes, [then]:the answer is refused as expired and the run is told', async () => {
    const { run } = await seedRun();
    const waiting = settled(desk.ask(run, approve));
    const question = await opened(run);
    now = new Date(now.getTime() + TEN_MINUTES);

    await expect(
      desk.answer(run.userId, run.conversationId, question.id, { optionId: 'approve' }),
    ).rejects.toBeInstanceOf(QuestionExpiredError);

    expect((await waiting).error).toBeInstanceOf(QuestionExpiredError);
    expect(await runStatus(run)).toBe('running');
    const closed = (await events(run)).filter((e) => e.type === 'question_closed');
    expect(closed.map((e) => e.payload)).toEqual([{ questionId: question.id, status: 'expired' }]);
  });

  it('[when]:nobody answers within 10 minutes, [then]:the wait rejects as expired', async () => {
    const { run } = await seedRun();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const waiting = settled(desk.ask(run, approve));
    await opened(run);
    now = new Date(now.getTime() + TEN_MINUTES);
    await vi.advanceTimersByTimeAsync(TEN_MINUTES);

    expect((await waiting).error).toBeInstanceOf(QuestionExpiredError);
  });

  it('[when]:a save_login question expires, [then]:the run gets discard', async () => {
    const { run } = await seedRun();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const waiting = settled(
      desk.ask(run, {
        kind: 'save_login',
        text: '로그인을 저장할까요?',
        options: [
          { id: 'keep', label: '저장' },
          { id: 'discard', label: '저장 안 함' },
        ],
      }),
    );
    await opened(run);
    now = new Date(now.getTime() + TEN_MINUTES);
    await vi.advanceTimersByTimeAsync(TEN_MINUTES);

    expect((await waiting).value).toEqual({ optionId: 'discard' });
  });

  it('[when]:the question cannot be opened and its cleanup close fails too, [then]:the failure is logged with the question id', async () => {
    const { run } = await seedRun();
    const warn = vi.spyOn(Logger.prototype, 'warn');
    vi.spyOn(runs, 'updateStatus').mockRejectedValue(new Error('status failed'));
    const questions = new QuestionAdapter(db);
    vi.spyOn(questions, 'updateToClosed').mockRejectedValue(new Error('close failed'));
    const broken = new QuestionDesk(questions, runs, log, () => now);

    await expect(broken.ask(run, approve)).rejects.toThrow('status failed');

    expect(warn.mock.calls.map((call) => String(call[0])).join('\n')).toContain('close failed');
  });

  it('[when]:answeredBy rejects, [then]:the failure is logged and the question stays open for the user', async () => {
    const { run } = await seedRun();
    const warn = vi.spyOn(Logger.prototype, 'warn');
    let fail!: (error: Error) => void;
    const answeredBy = new Promise<string>((_resolve, reject) => {
      fail = reject;
    });
    const waiting = desk.ask(run, {
      kind: 'fill_login',
      text: '입력해 주세요',
      options: [
        { id: 'submitted', label: '입력했어요' },
        { id: 'cancel', label: '취소' },
      ],
      answeredBy,
    });
    const question = await opened(run);
    fail(new Error('source broke'));

    await vi.waitFor(() => expect(warn.mock.calls.map((call) => String(call[0])).join('\n')).toContain('source broke'));
    await desk.answer(run.userId, run.conversationId, question.id, { optionId: 'cancel' });
    expect(await waiting).toEqual({ optionId: 'cancel' });
  });

  it('[when]:answeredBy settles before the user, [then]:it wins the row and a later user answer is refused', async () => {
    const { run } = await seedRun();
    let submit!: (optionId: string) => void;
    const answeredBy = new Promise<string>((resolve) => {
      submit = resolve;
    });
    const waiting = desk.ask(run, {
      kind: 'fill_login',
      text: '입력해 주세요',
      options: [
        { id: 'submitted', label: '입력했어요' },
        { id: 'another_way', label: '다른 방법' },
        { id: 'cancel', label: '취소' },
      ],
      answeredBy,
    });
    const question = await opened(run);

    submit('submitted');

    expect(await waiting).toEqual({ optionId: 'submitted' });
    await expect(
      desk.answer(run.userId, run.conversationId, question.id, { optionId: 'another_way' }),
    ).rejects.toBeInstanceOf(QuestionAlreadyAnsweredError);
  });

  it('[when]:the user answers before answeredBy settles, [then]:the user answer is what the run gets', async () => {
    const { run } = await seedRun();
    let submit!: (optionId: string) => void;
    const answeredBy = new Promise<string>((resolve) => {
      submit = resolve;
    });
    const waiting = desk.ask(run, {
      kind: 'fill_login',
      text: '입력해 주세요',
      options: [
        { id: 'submitted', label: '입력했어요' },
        { id: 'cancel', label: '취소' },
      ],
      answeredBy,
    });
    const question = await opened(run);
    await desk.answer(run.userId, run.conversationId, question.id, { optionId: 'cancel' });

    submit('submitted');

    expect(await waiting).toEqual({ optionId: 'cancel' });
    expect((await events(run)).filter((e) => e.type === 'question_closed')).toHaveLength(1);
  });

  it('[when]:the run is aborted while waiting, [then]:the wait rejects with RunCancelledError and no row stays open', async () => {
    const { run, abort } = await seedRun();
    const waiting = settled(desk.ask(run, approve));
    const question = await opened(run);

    abort();

    expect((await waiting).error).toBeInstanceOf(RunCancelledError);
    const row = await db
      .selectFrom('questions')
      .select('status')
      .where('id', '=', question.id)
      .executeTakeFirstOrThrow();
    expect(row.status).toBe('cancelled');
    const closed = (await events(run)).filter((e) => e.type === 'question_closed');
    expect(closed.map((e) => e.payload)).toEqual([{ questionId: question.id, status: 'cancelled' }]);
  });

  it('[when]:the run is aborted while the question is being stored, [then]:ask rejects as cancelled at once and the row is closed as cancelled', async () => {
    const { run, abort } = await seedRun();
    const store = new QuestionAdapter(db);
    const insert = store.insert.bind(store);
    vi.spyOn(store, 'insert').mockImplementation(async (row) => {
      await insert(row);
      abort();
    });
    desk = new QuestionDesk(store, runs, log, () => now);

    const outcome = await settled(desk.ask(run, approve));

    expect(outcome.error).toBeInstanceOf(RunCancelledError);
    const rows = await db.selectFrom('questions').select('status').where('run_id', '=', run.runId).execute();
    expect(rows).toEqual([{ status: 'cancelled' }]);
  });

  describe('a question with a link', () => {
    const liveLink = { url: 'https://kernel.example/live/abc?token=secret', expiresAt: '2026-12-21T09:05:00.000Z' };

    async function askWithLink() {
      const { run } = await seedRun();
      const link = vi.fn(async () => liveLink);
      void desk.ask(run, {
        kind: 'use_live_view',
        text: '직접 로그인해 주세요',
        options: [
          { id: 'done', label: '완료' },
          { id: 'cancel', label: '취소' },
        ],
        link,
      });
      const question = await opened(run);
      return { run, link, question };
    }

    it('[when]:a question has a link, [then]:no event carries it', async () => {
      const { run, link, question } = await askWithLink();

      const all = JSON.stringify(await events(run));

      expect(all).not.toContain('kernel.example');
      expect(question.hasLink).toBe(true);
      expect(link).not.toHaveBeenCalled();
    });

    it('[when]:the owner asks for the link, [then]:the link comes back', async () => {
      const { run, question } = await askWithLink();

      const link = await desk.link(run.userId, run.conversationId, question.id);

      expect(link).toEqual(liveLink);
    });
  });

  it('[when]:another user asks for the answer or the link, [then]:the question is not found and stays open', async () => {
    const { run } = await seedRun();
    const stranger = await seedRun();
    void desk.ask(run, {
      ...approve,
      link: async () => ({ url: 'https://x.example', expiresAt: '2026-12-21T09:05:00.000Z' }),
    });
    const question = await opened(run);

    await expect(
      desk.answer(stranger.run.userId, run.conversationId, question.id, { optionId: 'approve' }),
    ).rejects.toBeInstanceOf(QuestionNotFoundError);
    await expect(desk.link(stranger.run.userId, run.conversationId, question.id)).rejects.toBeInstanceOf(
      QuestionNotFoundError,
    );

    expect(await runStatus(run)).toBe('waiting_for_user');
  });

  it('[when]:the owner answers after another user was refused, [then]:the run gets the answer', async () => {
    const { run } = await seedRun();
    const stranger = await seedRun();
    const waiting = desk.ask(run, approve);
    const question = await opened(run);
    await desk
      .answer(stranger.run.userId, run.conversationId, question.id, { optionId: 'reject' })
      .catch(() => undefined);

    await desk.answer(run.userId, run.conversationId, question.id, { optionId: 'approve' });

    expect(await waiting).toEqual({ optionId: 'approve' });
  });

  it('[when]:a link is asked for on a question without one, [then]:it is not found', async () => {
    const { run } = await seedRun();
    void desk.ask(run, approve);
    const question = await opened(run);

    await expect(desk.link(run.userId, run.conversationId, question.id)).rejects.toBeInstanceOf(QuestionNotFoundError);
  });

  it('[when]:a link is asked for on a closed question, [then]:it is not found', async () => {
    const { run } = await seedRun();
    const waiting = desk.ask(run, {
      ...approve,
      link: async () => ({ url: 'https://x.example', expiresAt: '2026-12-21T09:05:00.000Z' }),
    });
    const question = await opened(run);
    await desk.answer(run.userId, run.conversationId, question.id, { optionId: 'approve' });
    await waiting;

    await expect(desk.link(run.userId, run.conversationId, question.id)).rejects.toBeInstanceOf(QuestionNotFoundError);
  });

  it('[when]:expireLeftovers runs after a restart, [then]:each pending row in each conversation closes as expired once, an answered row stays and a second call changes nothing', async () => {
    const port = new QuestionAdapter(db);
    const first = await seedRun();
    const second = await seedRun();
    const leftoverIds = [first.run, second.run].map(() => crypto.randomUUID());
    const expiresAt = new Date(now.getTime() + TEN_MINUTES);
    const payload = { options: [{ id: 'approve', label: '승인' }], allowsText: false };
    await port.insert({ id: leftoverIds[0]!, runId: first.run.runId, kind: 'approve_action', payload, expiresAt });
    await port.insert({ id: leftoverIds[1]!, runId: second.run.runId, kind: 'approve_action', payload, expiresAt });
    const third = await seedRun();
    const answeredId = crypto.randomUUID();
    await port.insert({ id: answeredId, runId: third.run.runId, kind: 'approve_action', payload, expiresAt });
    await port.updateToAnswered(answeredId, { optionId: 'approve' });

    await desk.expireLeftovers();
    await desk.expireLeftovers();

    const closedOf = async (run: RunContext): Promise<unknown[]> =>
      (await events(run)).filter((e) => e.type === 'question_closed').map((e) => e.payload);
    expect(await closedOf(first.run)).toEqual([{ questionId: leftoverIds[0], status: 'expired' }]);
    expect(await closedOf(second.run)).toEqual([{ questionId: leftoverIds[1], status: 'expired' }]);
    expect(await closedOf(third.run)).toEqual([]);
    const rows = await db
      .selectFrom('questions')
      .select(['id', 'status'])
      .where('id', 'in', [...leftoverIds, answeredId])
      .execute();
    const statuses = Object.fromEntries(rows.map((r) => [r.id, r.status]));
    expect(statuses).toEqual({
      [leftoverIds[0]!]: 'expired',
      [leftoverIds[1]!]: 'expired',
      [answeredId]: 'answered',
    });
  });
});
