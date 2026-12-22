import { StandardSchemaValidationPipe } from '@nestjs/common';
import type { INestApplication } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, APP_PIPE } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import type { Kysely } from 'kysely';
import request from 'supertest';
import { AnswerQuestionController } from '@/adapter/inbound-service/conversations/answer-question.controller.js';
import { CancelRunController } from '@/adapter/inbound-service/conversations/cancel-run.controller.js';
import { CreateConversationController } from '@/adapter/inbound-service/conversations/create-conversation.controller.js';
import { DeleteConversationController } from '@/adapter/inbound-service/conversations/delete-conversation.controller.js';
import { GetConversationController } from '@/adapter/inbound-service/conversations/get-conversation.controller.js';
import { GetEventsController } from '@/adapter/inbound-service/conversations/get-events.controller.js';
import { GetImageController } from '@/adapter/inbound-service/conversations/get-image.controller.js';
import { GetQuestionLinkController } from '@/adapter/inbound-service/conversations/get-question-link.controller.js';
import { SendMessageController } from '@/adapter/inbound-service/conversations/send-message.controller.js';
import { AccessKeyGuard } from '@/adapter/inbound-service/shared/access-key.guard.js';
import { HttpErrorFilter } from '@/adapter/inbound-service/shared/http-error.filter.js';
import { DATABASE } from '@/adapter/outbound/kysely/database.module.js';
import type { Database } from '@/adapter/outbound/kysely/schema.js';
import { ConversationEventAdapter } from '@/adapter/outbound/repository/conversation-event.adapter.js';
import { ConversationAdapter } from '@/adapter/outbound/repository/conversation.adapter.js';
import { QuestionAdapter } from '@/adapter/outbound/repository/question.adapter.js';
import { RunAdapter } from '@/adapter/outbound/repository/run.adapter.js';
import { UserAdapter } from '@/adapter/outbound/repository/user.adapter.js';
import { AnswerQuestionHandler } from '@/application/handler/answer-question.handler.js';
import { CancelRunHandler } from '@/application/handler/cancel-run.handler.js';
import { CreateConversationHandler } from '@/application/handler/create-conversation.handler.js';
import { DeleteConversationHandler } from '@/application/handler/delete-conversation.handler.js';
import { GetConversationHandler } from '@/application/handler/get-conversation.handler.js';
import { GetEventsHandler } from '@/application/handler/get-events.handler.js';
import { GetImageHandler } from '@/application/handler/get-image.handler.js';
import { GetQuestionLinkHandler } from '@/application/handler/get-question-link.handler.js';
import { SendMessageHandler } from '@/application/handler/send-message.handler.js';
import { ANSWER_QUESTION } from '@/application/port/inbound/answer-question.port.js';
import { CANCEL_RUN } from '@/application/port/inbound/cancel-run.port.js';
import { CREATE_CONVERSATION } from '@/application/port/inbound/create-conversation.port.js';
import { DELETE_CONVERSATION } from '@/application/port/inbound/delete-conversation.port.js';
import { GET_CONVERSATION } from '@/application/port/inbound/get-conversation.port.js';
import { GET_EVENTS } from '@/application/port/inbound/get-events.port.js';
import { GET_IMAGE } from '@/application/port/inbound/get-image.port.js';
import { GET_QUESTION_LINK } from '@/application/port/inbound/get-question-link.port.js';
import { SEND_MESSAGE } from '@/application/port/inbound/send-message.port.js';
import { BROWSER_PAGES } from '@/application/port/outbound/browser-page.port.js';
import { CONVERSATION_EVENT_PORT } from '@/application/port/outbound/conversation-event.port.js';
import { CONVERSATION_PORT } from '@/application/port/outbound/conversation.port.js';
import { QUESTION_PORT } from '@/application/port/outbound/question.port.js';
import { RUN_PORT } from '@/application/port/outbound/run.port.js';
import { USER_PORT } from '@/application/port/outbound/user.port.js';
import { AgentLoop } from '@/application/service/agent/agent-loop.js';
import { AgentTextBook } from '@/application/service/agent/agent-text-book.js';
import type { AgentTexts } from '@/application/service/agent/agent-texts.js';
import { QuestionExpiredError, type NewQuestion } from '@/application/service/agent/collaborators.js';
import { EventLog } from '@/application/service/conversation/event-log.js';
import { ImageStore } from '@/application/service/conversation/image-store.js';
import { QuestionDesk } from '@/application/service/conversation/question-desk.js';
import { RunCancelledError } from '@/application/service/run/run-cancelled-error.js';
import type { RunContext, RunOutcome } from '@/application/service/run/run-context.js';
import { RunRegistry } from '@/application/service/run/run-registry.js';
import { RunReporter } from '@/application/service/run/run-reporter.js';
import { AccessKey } from '@/lib/access-key.js';
import { CreateUser } from '../../../../resources/script/create-user.js';
import { CLOCK, KoreaDate } from '@/lib/korea-date.js';
import { LOGIN_DESK } from '@/application/service/agent/collaborators.js';
import { startTestDatabase } from '../../../__support__/test-database.js';
import { putImage } from '../../../__support__/put-image.js';

const approve: NewQuestion = {
  kind: 'approve_action',
  text: '눌러도 될까요?',
  options: [
    { id: 'approve', label: '승인' },
    { id: 'reject', label: '거절' },
  ],
};

const uuid = () => crypto.randomUUID();

describe('conversation routes', () => {
  let db: Kysely<Database>;
  let stop: () => Promise<void>;

  beforeAll(async () => {
    ({ db, stop } = await startTestDatabase());
  }, 90_000);

  afterAll(async () => {
    await stop();
  });

  let app: INestApplication;
  let images: ImageStore;
  let now: Date;
  let script: (run: RunContext, desk: QuestionDesk) => Promise<RunOutcome>;
  let seen: RunContext[];
  let endedConversations: string[];
  let key: string;
  let otherKey: string;

  beforeEach(async () => {
    await db.deleteFrom('conversations').execute();
    await db.deleteFrom('users').execute();
    key = await seedUser('mine');
    otherKey = await seedUser('other');
    now = new Date('2026-12-22T01:00:00.000Z');
    seen = [];
    endedConversations = [];
    script = () => Promise.resolve({ status: 'completed', answer: '끝났어요', result: 'succeeded' });
    images = new ImageStore();

    const moduleRef = await Test.createTestingModule({
      controllers: [
        CreateConversationController,
        GetConversationController,
        DeleteConversationController,
        SendMessageController,
        GetEventsController,
        GetImageController,
        GetQuestionLinkController,
        AnswerQuestionController,
        CancelRunController,
      ],
      providers: [
        { provide: DATABASE, useValue: db },
        { provide: USER_PORT, useClass: UserAdapter },
        { provide: CONVERSATION_PORT, useClass: ConversationAdapter },
        { provide: CONVERSATION_EVENT_PORT, useClass: ConversationEventAdapter },
        { provide: RUN_PORT, useClass: RunAdapter },
        { provide: QUESTION_PORT, useClass: QuestionAdapter },
        { provide: CLOCK, useValue: () => now },
        { provide: ImageStore, useValue: images },
        KoreaDate,
        EventLog,
        QuestionDesk,
        RunRegistry,
        {
          provide: AgentTextBook,
          useValue: { load: () => Promise.resolve({ say: () => '문제' } as unknown as AgentTexts) },
        },
        {
          provide: AgentLoop,
          useFactory: (desk: QuestionDesk) => ({
            run: (run: RunContext) => {
              seen.push(run);
              return script(run, desk);
            },
          }),
          inject: [QuestionDesk],
        },
        {
          provide: BROWSER_PAGES,
          useValue: {
            endRun: () => Promise.resolve(),
            summary: () => null,
            endConversation: (id: string) => {
              endedConversations.push(id);
              return Promise.resolve();
            },
          },
        },
        { provide: LOGIN_DESK, useValue: { endRun: () => Promise.resolve() } },
        { provide: RunReporter, useValue: { report: () => Promise.resolve() } },
        { provide: CREATE_CONVERSATION, useClass: CreateConversationHandler },
        { provide: GET_CONVERSATION, useClass: GetConversationHandler },
        { provide: DELETE_CONVERSATION, useClass: DeleteConversationHandler },
        { provide: SEND_MESSAGE, useClass: SendMessageHandler },
        { provide: GET_EVENTS, useClass: GetEventsHandler },
        { provide: GET_IMAGE, useClass: GetImageHandler },
        { provide: GET_QUESTION_LINK, useClass: GetQuestionLinkHandler },
        { provide: ANSWER_QUESTION, useClass: AnswerQuestionHandler },
        { provide: CANCEL_RUN, useClass: CancelRunHandler },
        { provide: APP_GUARD, useClass: AccessKeyGuard },
        { provide: APP_FILTER, useClass: HttpErrorFilter },
        { provide: APP_PIPE, useClass: StandardSchemaValidationPipe },
      ],
    }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
  });

  afterEach(async () => {
    await app.get(RunRegistry).abortAll();
    await app.close();
  });

  async function seedUser(displayName: string): Promise<string> {
    const accessKey = CreateUser.generateAccessKey('staging');
    await db
      .insertInto('users')
      .values({ display_name: displayName, access_key_hash: AccessKey.hash(accessKey), revoked_at: null })
      .execute();
    return accessKey;
  }

  const api = (method: 'get' | 'post' | 'delete', path: string, as = key) =>
    request(app.getHttpServer())[method](path).set('Authorization', `Bearer ${as}`);

  async function newConversation(as = key): Promise<string> {
    const response = await api('post', '/conversations', as);
    return response.body.conversationId as string;
  }

  async function send(conversationId: string, text = '안녕', clientMessageId = uuid(), as = key) {
    return api('post', `/conversations/${conversationId}/messages`, as).send({ clientMessageId, text });
  }

  async function types(conversationId: string): Promise<string[]> {
    const response = await api('get', `/conversations/${conversationId}/events?after=0`);
    return (response.body.events as { type: string }[]).map((event) => event.type);
  }

  function blockUntilCancelled(): void {
    script = (run) =>
      new Promise((resolve) => {
        const cancelled: RunOutcome = { status: 'cancelled', answer: '멈췄어요', result: 'failed' };
        if (run.signal.aborted) {
          resolve(cancelled);
        }
        run.signal.addEventListener('abort', () => resolve(cancelled));
      });
  }

  function askAndWait(question: NewQuestion): void {
    script = async (run, desk) => {
      try {
        await desk.ask(run, question);
        return { status: 'completed', answer: '끝', result: 'succeeded' };
      } catch (error) {
        if (error instanceof RunCancelledError) {
          return { status: 'cancelled', answer: '멈췄어요', result: 'failed' };
        } else if (error instanceof QuestionExpiredError) {
          return { status: 'cancelled', answer: '시간이 지났어요', result: 'failed', failureCode: 'question_expired' };
        } else {
          throw error;
        }
      }
    };
  }

  async function openQuestion(conversationId: string): Promise<{ id: string; hasLink: boolean }> {
    let question: { id: string; hasLink: boolean } | null = null;
    await vi.waitFor(async () => {
      const response = await api('get', `/conversations/${conversationId}`);
      question = response.body.openQuestion;
      expect(question).not.toBeNull();
    });
    return question as unknown as { id: string; hasLink: boolean };
  }

  describe('POST /conversations and GET /conversations/:id', () => {
    it('[when]:a conversation is created, [then]:201 with an id and the conversation reads empty', async () => {
      const response = await api('post', '/conversations');
      const id = response.body.conversationId as string;

      const read = await api('get', `/conversations/${id}`);

      expect(response.status).toBe(201);
      expect(read.status).toBe(200);
      expect(read.body).toEqual({ conversationId: id, activeRunId: null, openQuestion: null, lastSeq: 0 });
    });

    it('[when]:a run is active, [then]:the conversation shows its run id and the last seq', async () => {
      blockUntilCancelled();
      const id = await newConversation();
      const runId = (await send(id)).body.runId as string;

      await vi.waitFor(async () => expect((await api('get', `/conversations/${id}`)).body.lastSeq).toBe(2));
      const read = await api('get', `/conversations/${id}`);

      expect(read.body).toEqual({ conversationId: id, activeRunId: runId, openQuestion: null, lastSeq: 2 });
    });

    it('[when]:the same user has the run in another conversation, [then]:this conversation shows no active run', async () => {
      blockUntilCancelled();
      const first = await newConversation();
      const second = await newConversation();
      await send(first);

      const read = await api('get', `/conversations/${second}`);

      expect(read.body.activeRunId).toBeNull();
    });

    it('[when]:a question is open, [then]:the conversation carries it with its link flag', async () => {
      askAndWait({
        ...approve,
        link: () => Promise.resolve({ url: 'https://live.example/x', expiresAt: '2026-12-22T02:00:00.000Z' }),
      });
      const id = await newConversation();
      await send(id);

      const question = await openQuestion(id);

      expect(question).toMatchObject({ kind: 'approve_action', hasLink: true, allowsText: false });
    });
  });

  describe('POST /conversations/:id/messages', () => {
    it('[when]:a message comes, [then]:202 with a run id before the run has its context', async () => {
      blockUntilCancelled();
      const id = await newConversation();

      const response = await send(id);

      expect(response.status).toBe(202);
      expect(response.body).toEqual({ runId: expect.any(String) });
      await vi.waitFor(() => expect(seen).toHaveLength(1));
      expect(seen[0]?.runId).toBe(response.body.runId);
    });

    it('[when]:the run finishes, [then]:the events read user_message, run_started and run_ended', async () => {
      const id = await newConversation();
      await send(id, '안녕');

      await vi.waitFor(async () => expect(await types(id)).toEqual(['user_message', 'run_started', 'run_ended']));
    });

    it('[when]:the same clientMessageId comes twice, [then]:both answers carry the same run id and one run works', async () => {
      const id = await newConversation();
      const clientMessageId = uuid();
      const first = await send(id, '안녕', clientMessageId);
      await vi.waitFor(async () => expect(await types(id)).toContain('run_ended'));

      const second = await send(id, '안녕', clientMessageId);

      expect(second.status).toBe(202);
      expect(second.body.runId).toBe(first.body.runId);
      expect(seen).toHaveLength(1);
    });

    it('[when]:a second message comes during a run, [then]:409 RUN_IN_PROGRESS with the active conversation and run', async () => {
      blockUntilCancelled();
      const id = await newConversation();
      const first = await send(id);

      const second = await send(id, '또');

      expect(second.status).toBe(409);
      expect(second.body).toEqual({
        code: 'RUN_IN_PROGRESS',
        message: expect.any(String),
        activeConversationId: id,
        activeRunId: first.body.runId,
      });
    });

    it('[when]:the user has a run in another conversation, [then]:409 names that conversation', async () => {
      blockUntilCancelled();
      const first = await newConversation();
      const second = await newConversation();
      const running = await send(first);

      const response = await send(second);

      expect(response.status).toBe(409);
      expect(response.body).toMatchObject({ activeConversationId: first, activeRunId: running.body.runId });
    });

    it('[when]:another user has a run, [then]:this user still starts one', async () => {
      blockUntilCancelled();
      const theirs = await newConversation(otherKey);
      await send(theirs, 'hi', uuid(), otherKey);
      const mine = await newConversation();

      const response = await send(mine);

      expect(response.status).toBe(202);
    });

    it.each([
      ['empty', ''],
      ['only spaces', '   '],
      ['4,001 characters', 'a'.repeat(4001)],
    ])('[when]:the text is %s, [then]:400 INVALID_REQUEST and no run starts', async (_name, text) => {
      const id = await newConversation();

      const response = await send(id, text);

      expect(response.status).toBe(400);
      expect(response.body.code).toBe('INVALID_REQUEST');
      expect(await types(id)).toEqual([]);
    });

    it('[when]:the text is 4,000 characters, [then]:202', async () => {
      const id = await newConversation();

      const response = await send(id, 'a'.repeat(4000));

      expect(response.status).toBe(202);
    });

    it('[when]:the text has spaces around it, [then]:the run gets it trimmed', async () => {
      const id = await newConversation();

      await send(id, '  안녕  ');

      await vi.waitFor(() => expect(seen[0]?.userText).toBe('안녕'));
    });

    it.each([{}, { text: 'a' }, { clientMessageId: 'x' }, { clientMessageId: '', text: 'a' }])(
      '[when]:the body is %j, [then]:400',
      async (body) => {
        const id = await newConversation();

        const response = await api('post', `/conversations/${id}/messages`).send(body);

        expect(response.status).toBe(400);
      },
    );
  });

  describe('GET /conversations/:id/events', () => {
    it('[when]:after is given, [then]:only later events return in order', async () => {
      const id = await newConversation();
      await send(id);
      await vi.waitFor(async () => expect(await types(id)).toHaveLength(3));

      const response = await api('get', `/conversations/${id}/events?after=1`);

      expect(response.body.events.map((e: { seq: number }) => e.seq)).toEqual([2, 3]);
      expect(response.body.events[0]).toEqual({
        seq: 2,
        type: 'run_started',
        payload: { runId: expect.any(String) },
        createdAt: expect.any(String),
      });
    });

    it('[when]:after is missing, [then]:everything returns', async () => {
      const id = await newConversation();
      await send(id);
      await vi.waitFor(async () => expect(await types(id)).toHaveLength(3));

      const response = await api('get', `/conversations/${id}/events`);

      expect(response.body.events).toHaveLength(3);
    });

    it.each(['abc', '-1', '1.5'])('[when]:after is %s, [then]:400', async (after) => {
      const id = await newConversation();

      const response = await api('get', `/conversations/${id}/events?after=${after}`);

      expect(response.status).toBe(400);
    });
  });

  describe('GET /conversations/:id/images/:imageId', () => {
    it('[when]:the image exists, [then]:200 image/png with no-store and the bytes', async () => {
      const id = await newConversation();
      const png = Buffer.from([137, 80, 78, 71, 1, 2, 3]);
      const imageId = putImage(images, id, png);

      const response = await api('get', `/conversations/${id}/images/${imageId}`)
        .buffer(true)
        .parse((res, done) => {
          const chunks: Buffer[] = [];
          res.on('data', (chunk: Buffer) => chunks.push(chunk));
          res.on('end', () => done(null, Buffer.concat(chunks)));
        });

      expect(response.status).toBe(200);
      expect(response.headers['content-type']).toBe('image/png');
      expect(response.headers['cache-control']).toBe('no-store');
      expect(response.body).toEqual(png);
    });

    it('[when]:the server dropped the image, [then]:404 with no-store', async () => {
      const id = await newConversation();

      const response = await api('get', `/conversations/${id}/images/${uuid()}`);

      expect(response.status).toBe(404);
      expect(response.headers['cache-control']).toBe('no-store');
    });
  });

  describe('GET /conversations/:id/questions/:qid/link', () => {
    it('[when]:the question has a link, [then]:200 with url and expiresAt and no-store', async () => {
      askAndWait({
        ...approve,
        link: () => Promise.resolve({ url: 'https://live.example/x', expiresAt: '2026-12-22T02:00:00.000Z' }),
      });
      const id = await newConversation();
      await send(id);
      const question = await openQuestion(id);

      const response = await api('get', `/conversations/${id}/questions/${question.id}/link`);

      expect(response.status).toBe(200);
      expect(response.body).toEqual({ url: 'https://live.example/x', expiresAt: '2026-12-22T02:00:00.000Z' });
      expect(response.headers['cache-control']).toBe('no-store');
    });

    it('[when]:the question has no link, [then]:404 with no-store', async () => {
      askAndWait(approve);
      const id = await newConversation();
      await send(id);
      const question = await openQuestion(id);

      const response = await api('get', `/conversations/${id}/questions/${question.id}/link`);

      expect(response.status).toBe(404);
      expect(response.headers['cache-control']).toBe('no-store');
    });

    it('[when]:the question is closed, [then]:404', async () => {
      askAndWait({
        ...approve,
        link: () => Promise.resolve({ url: 'https://live.example/x', expiresAt: '2026-12-22T02:00:00.000Z' }),
      });
      const id = await newConversation();
      await send(id);
      const question = await openQuestion(id);
      await api('post', `/conversations/${id}/questions/${question.id}/answer`).send({ optionId: 'approve' });

      const response = await api('get', `/conversations/${id}/questions/${question.id}/link`);

      expect(response.status).toBe(404);
    });
  });

  describe('POST /conversations/:id/questions/:qid/answer', () => {
    async function asked(): Promise<{ id: string; questionId: string }> {
      askAndWait(approve);
      const id = await newConversation();
      await send(id);
      const question = await openQuestion(id);
      return { id, questionId: question.id };
    }

    const answer = (id: string, questionId: string, body: object, as = key) =>
      api('post', `/conversations/${id}/questions/${questionId}/answer`, as).send(body);

    it('[when]:an option is answered, [then]:200 answered and the run goes on', async () => {
      const { id, questionId } = await asked();

      const first = await answer(id, questionId, { optionId: 'approve' });

      expect(first.status).toBe(200);
      expect(first.body).toEqual({ status: 'answered' });
      await vi.waitFor(async () => expect(await types(id)).toContain('run_ended'));
    });

    it('[when]:the same option is answered again, [then]:200', async () => {
      const { id, questionId } = await asked();
      await answer(id, questionId, { optionId: 'approve' });

      const again = await answer(id, questionId, { optionId: 'approve' });

      expect(again.status).toBe(200);
    });

    it('[when]:an option that is not offered is sent, [then]:400 INVALID_ANSWER', async () => {
      const { id, questionId } = await asked();

      const response = await answer(id, questionId, { optionId: 'maybe' });

      expect(response.status).toBe(400);
      expect(response.body.code).toBe('INVALID_ANSWER');
    });

    it('[when]:another answer comes after the first, [then]:409 QUESTION_ALREADY_ANSWERED', async () => {
      const { id, questionId } = await asked();
      await answer(id, questionId, { optionId: 'approve' });

      const response = await answer(id, questionId, { optionId: 'reject' });

      expect(response.status).toBe(409);
      expect(response.body.code).toBe('QUESTION_ALREADY_ANSWERED');
    });

    it('[when]:the question lived past ten minutes, [then]:410 QUESTION_EXPIRED', async () => {
      const { id, questionId } = await asked();
      now = new Date(now.getTime() + 11 * 60 * 1000);

      const response = await answer(id, questionId, { optionId: 'approve' });

      expect(response.status).toBe(410);
      expect(response.body.code).toBe('QUESTION_EXPIRED');
    });

    it('[when]:the body has no optionId, [then]:400 INVALID_REQUEST', async () => {
      const { id, questionId } = await asked();

      const response = await answer(id, questionId, {});

      expect(response.status).toBe(400);
      expect(response.body.code).toBe('INVALID_REQUEST');
    });
  });

  describe('POST /conversations/:id/runs/:runId/cancel', () => {
    it('[when]:a running run is cancelled, [then]:202 and the run ends as cancelled', async () => {
      blockUntilCancelled();
      const id = await newConversation();
      const runId = (await send(id)).body.runId as string;
      await vi.waitFor(() => expect(seen).toHaveLength(1));

      const response = await api('post', `/conversations/${id}/runs/${runId}/cancel`);
      await vi.waitFor(async () => expect(await types(id)).toContain('run_ended'));

      expect(response.status).toBe(202);
      expect((await new RunAdapter(db).findById(runId))?.status).toBe('cancelled');
    });

    it('[when]:a finished run is cancelled again, [then]:202', async () => {
      blockUntilCancelled();
      const id = await newConversation();
      const runId = (await send(id)).body.runId as string;
      await vi.waitFor(() => expect(seen).toHaveLength(1));
      await api('post', `/conversations/${id}/runs/${runId}/cancel`);
      await vi.waitFor(async () => expect(await types(id)).toContain('run_ended'));

      const second = await api('post', `/conversations/${id}/runs/${runId}/cancel`);

      expect(second.status).toBe(202);
    });

    it('[when]:the run id belongs to another conversation, [then]:404', async () => {
      blockUntilCancelled();
      const first = await newConversation();
      const second = await newConversation();
      const runId = (await send(first)).body.runId as string;

      const response = await api('post', `/conversations/${second}/runs/${runId}/cancel`);

      expect(response.status).toBe(404);
    });

    it('[when]:a question is open, [then]:cancel closes it as cancelled and the run ends once', async () => {
      askAndWait(approve);
      const id = await newConversation();
      const runId = (await send(id)).body.runId as string;
      await openQuestion(id);

      await api('post', `/conversations/${id}/runs/${runId}/cancel`);
      await vi.waitFor(async () => expect(await types(id)).toContain('run_ended'));

      const all = await api('get', `/conversations/${id}/events`);
      const closed = all.body.events.find((e: { type: string }) => e.type === 'question_closed');
      expect(closed.payload.status).toBe('cancelled');
      expect((await types(id)).filter((type) => type === 'run_ended')).toHaveLength(1);
    });
  });

  describe('DELETE /conversations/:id', () => {
    it('[when]:a conversation with a running run is deleted, [then]:204, the run ended first, the browser, images and row are gone', async () => {
      blockUntilCancelled();
      const id = await newConversation();
      await send(id);
      const imageId = putImage(images, id, Buffer.from([1]));
      const owner = await db
        .selectFrom('users')
        .select('id')
        .where('display_name', '=', 'mine')
        .executeTakeFirstOrThrow();
      await vi.waitFor(() => expect(seen).toHaveLength(1));

      const response = await api('delete', `/conversations/${id}`);
      const stored = await new ConversationAdapter(db).findByIdAndUserId(id, owner.id);

      expect(response.status).toBe(204);
      expect(seen[0]?.signal.aborted).toBe(true);
      expect(endedConversations).toEqual([id]);
      expect(images.get(id, imageId)).toBeNull();
      expect(stored).toBeNull();
      expect((await api('get', `/conversations/${id}`)).status).toBe(404);
    });

    it('[when]:it is deleted twice, [then]:the second is 404', async () => {
      const id = await newConversation();
      await api('delete', `/conversations/${id}`);

      const response = await api('delete', `/conversations/${id}`);

      expect(response.status).toBe(404);
    });
  });

  describe('another user and malformed ids', () => {
    const routes: [string, (id: string) => { method: 'get' | 'post' | 'delete'; path: string }][] = [
      ['GET conversation', (id) => ({ method: 'get', path: `/conversations/${id}` })],
      ['DELETE conversation', (id) => ({ method: 'delete', path: `/conversations/${id}` })],
      ['POST messages', (id) => ({ method: 'post', path: `/conversations/${id}/messages` })],
      ['GET events', (id) => ({ method: 'get', path: `/conversations/${id}/events` })],
      ['GET image', (id) => ({ method: 'get', path: `/conversations/${id}/images/${uuid()}` })],
      ['GET link', (id) => ({ method: 'get', path: `/conversations/${id}/questions/${uuid()}/link` })],
      ['POST answer', (id) => ({ method: 'post', path: `/conversations/${id}/questions/${uuid()}/answer` })],
      ['POST cancel', (id) => ({ method: 'post', path: `/conversations/${id}/runs/${uuid()}/cancel` })],
    ];

    it.each(routes)(
      "[when]:%s is called with another user's conversation, [then]:404 NOT_FOUND",
      async (_name, build) => {
        const mine = await newConversation();
        const { method, path } = build(mine);

        const response = await api(method, path, otherKey).send({
          clientMessageId: 'x',
          text: 'a',
          optionId: 'approve',
        });

        expect(response.status).toBe(404);
        expect(response.body.code).toBe('NOT_FOUND');
      },
    );

    it.each(routes)(
      "[when]:%s is called with an unknown id, [then]:404 NOT_FOUND, the same as for another user's",
      async (_name, build) => {
        const { method, path } = build(uuid());

        const response = await api(method, path).send({ clientMessageId: 'x', text: 'a', optionId: 'approve' });

        expect(response.status).toBe(404);
        expect(response.body.code).toBe('NOT_FOUND');
      },
    );

    it.each(routes)('[when]:%s is called with a malformed id, [then]:404 NOT_FOUND', async (_name, build) => {
      const { method, path } = build('not-an-id');

      const response = await api(method, path).send({ clientMessageId: 'x', text: 'a', optionId: 'approve' });

      expect(response.status).toBe(404);
      expect(response.body.code).toBe('NOT_FOUND');
    });

    it('[when]:another user answers my question, [then]:404 and my run keeps waiting', async () => {
      askAndWait(approve);
      const id = await newConversation();
      await send(id);
      const question = await openQuestion(id);

      const response = await api('post', `/conversations/${id}/questions/${question.id}/answer`, otherKey).send({
        optionId: 'approve',
      });

      expect(response.status).toBe(404);
      expect((await api('get', `/conversations/${id}`)).body.openQuestion).not.toBeNull();
    });

    it('[when]:the key is missing, [then]:401', async () => {
      const response = await request(app.getHttpServer()).post('/conversations');

      expect(response.status).toBe(401);
    });
  });
});
