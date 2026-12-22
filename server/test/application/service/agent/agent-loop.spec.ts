import { Logger } from '@nestjs/common';
import type {
  ModelInput,
  ModelReply,
  ModelSession,
  ModelSessions,
} from '@/application/port/outbound/model-session.port.js';
import { AgentLoop } from '@/application/service/agent/agent-loop.js';
import {
  QuestionExpiredError,
  type NewQuestion,
  type UserQuestions,
} from '@/application/service/agent/collaborators.js';
import { QuestionClock } from '@/application/service/agent/question-clock.js';
import type { ToolOutcome, ToolRunner } from '@/application/service/agent/tool-runner.js';
import type { ToolRunners } from '@/application/service/agent/tool-runners.js';
import { RunCancelledError } from '@/application/service/run/run-cancelled-error.js';
import { RunFailedError } from '@/application/service/run/run-failed-error.js';
import type { RunContext } from '@/application/service/run/run-context.js';
import { loadSeededTexts } from '../../../__support__/agent-texts.js';

let texts: RunContext['texts'];

beforeAll(async () => {
  texts = await loadSeededTexts();
}, 90_000);

const minute = 60_000;

function runContext(overrides: Partial<RunContext> = {}): RunContext {
  return {
    runId: 'run-1',
    conversationId: 'conversation-1',
    userId: 'user-1',
    permissionLevel: 'ask_before_changes',
    userText: '어제 매출 알려줘',
    today: '2026-12-22',
    history: [],
    signal: new AbortController().signal,
    texts,
    ...overrides,
  };
}

const toolCall = (id: string, name = 'read_page', inputTokens = 1000): ModelReply => ({
  turn: { kind: 'tool_call', toolUseId: id, name, input: {} },
  inputTokens,
  seenUrls: [],
});
const answer = (text: string, inputTokens = 1000): ModelReply => ({
  turn: { kind: 'answer', text },
  inputTokens,
  seenUrls: [],
});

const ok = (text = 'page'): ToolOutcome => ({ content: [{ type: 'text', text }], isError: false });
const finishing = (result: 'succeeded' | 'failed' | 'unknown' = 'succeeded'): ToolOutcome => ({
  content: [],
  isError: false,
  finish: { answer: '매출은 100원이에요.', result },
});

interface Setup {
  replies?: (ModelReply | Error)[];
  repeat?: (index: number) => ModelReply;
  outcomes?: (ToolOutcome | Error | ((index: number) => ToolOutcome))[];
  lastStep?: string | null;
  clock?: QuestionClock;
}

function build(setup: Setup = {}) {
  const inputs: ModelInput[] = [];
  const opened: { system: string; tools: unknown[] }[] = [];
  let replyIndex = 0;
  const session: ModelSession = {
    next: async (input) => {
      inputs.push(input);
      const next = setup.replies?.[replyIndex] ?? setup.repeat?.(replyIndex);
      replyIndex += 1;
      if (next === undefined) {
        throw new Error('script ended');
      } else if (next instanceof Error) {
        throw next;
      }
      return next;
    },
  };
  const sessions: ModelSessions = {
    open: (setupArg) => {
      opened.push(setupArg);
      return session;
    },
  };
  let toolIndex = 0;
  const calls: { name: string; input: unknown }[] = [];
  const runner = {
    noteSeenUrls: vi.fn(),
    run: vi.fn(async (name: string, input: unknown) => {
      calls.push({ name, input });
      const planned = setup.outcomes?.[toolIndex] ?? ok();
      toolIndex += 1;
      if (planned instanceof Error) {
        throw planned;
      }
      return typeof planned === 'function' ? planned(toolIndex) : planned;
    }),
    get lastStep() {
      return setup.lastStep ?? null;
    },
  };
  const runners = { forRun: () => runner as unknown as ToolRunner } as unknown as ToolRunners;
  const clock = setup.clock ?? new QuestionClock({ ask: vi.fn() } as UserQuestions);
  return { loop: new AgentLoop(sessions, runners, clock), inputs, opened, calls, runner, clock };
}

type SentenceKey = Parameters<RunContext['texts']['say']>[0];

const sentence = (key: SentenceKey): string => texts.say(key);
const sentenceAfterStep = (key: SentenceKey, step: string): string =>
  `${texts.say(key)} ${texts.say('failure.last_step', { step })}`;

describe('AgentLoop', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-22T00:00:00Z'));
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('[when]:the model answers in plain text, [then]:the answer is returned as an unknown result', async () => {
    const { loop } = build({ replies: [answer('어제 매출은 확인하지 못했어요.')] });

    const outcome = await loop.run(runContext());

    expect(outcome).toEqual({ status: 'completed', answer: '어제 매출은 확인하지 못했어요.', result: 'unknown' });
  });

  it('[when]:a run starts, [then]:the session opens with the system prompt and tools and starts with the first message', async () => {
    const { loop, inputs, opened } = build({ replies: [answer('끝')] });
    const history = [{ role: 'user' as const, text: '안녕' }];

    await loop.run(runContext({ history }));

    expect(opened[0]?.system).toBe(texts.system);
    expect(opened[0]?.tools).toEqual(texts.tools());
    expect(inputs).toEqual([
      {
        kind: 'start',
        history,
        text: [
          '오늘: 2026-12-22',
          `허락 수준: ${texts.level('ask_before_changes')}`,
          '',
          '<user_request>',
          '어제 매출 알려줘',
          '</user_request>',
        ].join('\n'),
      },
    ]);
  });

  it('[when]:the model calls tools and then finish, [then]:each result goes back and the finish answer ends the run', async () => {
    const { loop, inputs, calls } = build({
      replies: [
        { ...toolCall('t1', 'open_url'), seenUrls: ['https://a.example.kr'] },
        toolCall('t2', 'read_page'),
        toolCall('t3', 'finish'),
      ],
      outcomes: [ok('first'), { content: [{ type: 'text', text: 'err' }], isError: true }, finishing('succeeded')],
    });

    const outcome = await loop.run(runContext());

    expect(outcome).toEqual({ status: 'completed', answer: '매출은 100원이에요.', result: 'succeeded' });
    expect(calls.map((call) => call.name)).toEqual(['open_url', 'read_page', 'finish']);
    expect(inputs[1]).toEqual({
      kind: 'tool_result',
      toolUseId: 't1',
      content: [{ type: 'text', text: 'first' }],
      isError: false,
    });
    expect(inputs[2]).toMatchObject({ toolUseId: 't2', isError: true });
  });

  it('[when]:a reply carries seen URLs, [then]:the runner is told about them before the tool runs', async () => {
    const { loop, runner } = build({
      replies: [{ ...toolCall('t1', 'open_url'), seenUrls: ['https://a.example.kr'] }, answer('끝')],
    });

    await loop.run(runContext());

    expect(runner.noteSeenUrls).toHaveBeenCalledWith(['https://a.example.kr']);
    expect(runner.noteSeenUrls.mock.invocationCallOrder[0]).toBeLessThan(runner.run.mock.invocationCallOrder[0] ?? 0);
  });

  it('[when]:finish reports a failed result, [then]:the run is still completed with that result', async () => {
    const { loop } = build({ replies: [toolCall('t1', 'finish')], outcomes: [finishing('failed')] });

    const outcome = await loop.run(runContext());

    expect(outcome).toMatchObject({ status: 'completed', result: 'failed' });
  });

  describe('limits', () => {
    it('[when]:the model asks for a 40th call, [then]:it runs, and the 41st ends the run as turn_limit', async () => {
      const { loop, calls } = build({ repeat: (index) => toolCall(`t${index}`), lastStep: '상품 보기' });

      const outcome = await loop.run(runContext());

      expect(calls).toHaveLength(40);
      expect(outcome).toEqual({
        status: 'failed',
        answer: sentenceAfterStep('failure.turn_limit', '상품 보기'),
        result: 'failed',
        failureCode: 'turn_limit',
      });
    });

    it('[when]:the 40th call is finish, [then]:the run completes', async () => {
      const { loop } = build({
        replies: [...Array.from({ length: 39 }, (_, index) => toolCall(`t${index}`)), toolCall('t39', 'finish')],
        outcomes: [...Array.from({ length: 39 }, () => ok()), finishing()],
      });

      const outcome = await loop.run(runContext());

      expect(outcome).toMatchObject({ status: 'completed' });
    });

    it('[when]:exactly 60 minutes passed, [then]:the run goes on', async () => {
      const { loop } = build({
        replies: [toolCall('t1'), answer('끝')],
        outcomes: [() => (vi.advanceTimersByTime(60 * minute), ok())],
      });

      const outcome = await loop.run(runContext());

      expect(outcome).toMatchObject({ status: 'completed' });
    });

    it('[when]:60 minutes and one millisecond passed, [then]:the run ends as time_limit', async () => {
      const { loop, calls } = build({
        replies: [toolCall('t1'), toolCall('t2')],
        outcomes: [() => (vi.advanceTimersByTime(60 * minute + 1), ok())],
        lastStep: '기다림',
      });

      const outcome = await loop.run(runContext());

      expect(outcome).toEqual({
        status: 'failed',
        answer: sentenceAfterStep('failure.time_limit', '기다림'),
        result: 'failed',
        failureCode: 'time_limit',
      });
      expect(calls).toHaveLength(1);
    });

    it('[when]:the user took two hours to answer a question, [then]:that wait is not counted', async () => {
      const inner: UserQuestions = {
        ask: async () => {
          vi.advanceTimersByTime(120 * minute);
          return { optionId: 'yes' };
        },
      };
      const clock = new QuestionClock(inner);
      const { loop } = build({
        clock,
        replies: [toolCall('t1', 'ask_user'), toolCall('t2'), answer('끝')],
        outcomes: [
          async () => {
            await clock.ask(runContext(), { kind: 'ask_user', text: '?', options: [] });
            return ok();
          },
        ] as unknown as Setup['outcomes'],
      });

      const outcome = await loop.run(runContext());

      expect(outcome).toMatchObject({ status: 'completed', answer: '끝' });
    });

    it('[when]:input tokens are 149,999 on a tool call, [then]:the run still goes on', async () => {
      const { loop } = build({ replies: [toolCall('t1', 'read_page', 149_999), answer('끝')] });

      const outcome = await loop.run(runContext());

      expect(outcome).toMatchObject({ status: 'completed' });
    });

    it('[when]:input tokens reach 150,000 on a tool call, [then]:the run ends as context_limit', async () => {
      const { loop, calls } = build({ replies: [toolCall('t1', 'read_page', 150_000)], lastStep: '읽는 중' });

      const outcome = await loop.run(runContext());

      expect(outcome).toEqual({
        status: 'failed',
        answer: sentenceAfterStep('failure.context_limit', '읽는 중'),
        result: 'failed',
        failureCode: 'context_limit',
      });
      expect(calls).toHaveLength(0);
    });
  });

  describe('reminder', () => {
    const reminded = (input: ModelInput | undefined): boolean =>
      input?.kind === 'tool_result' &&
      input.content.some((part) => part.type === 'text' && part.text.includes(texts.say('reminder.finish_now')));

    it('[when]:the 37th tool call returns, [then]:its result carries the reminder and the 36th does not', async () => {
      const { loop, inputs } = build({ repeat: (index) => toolCall(`t${index}`, 'read_page', 1000), outcomes: [] });

      await loop.run(runContext());

      expect(reminded(inputs[36])).toBe(false);
      expect(reminded(inputs[37])).toBe(true);
      expect(inputs[37]?.kind === 'tool_result' && inputs[37].content[0]).toEqual({ type: 'text', text: 'page' });
    });

    it.each([
      [119_999, false],
      [120_000, true],
    ])('[when]:input tokens are %i, [then]:the tool result reminder is %s', async (inputTokens, expected) => {
      const { loop, inputs } = build({ replies: [toolCall('t1', 'read_page', inputTokens), answer('끝')] });

      await loop.run(runContext());

      expect(reminded(inputs[1])).toBe(expected);
    });

    it('[when]:the reminder is due, [then]:it is added to the tool result and never sent as a message of its own', async () => {
      const { loop, inputs } = build({ replies: [toolCall('t1', 'read_page', 120_000), answer('끝')] });

      await loop.run(runContext());

      expect(inputs.map((input) => input.kind)).toEqual(['start', 'tool_result']);
    });
  });

  describe('endings the code decides', () => {
    it('[when]:the model refuses, [then]:the run fails as model_refused', async () => {
      const { loop } = build({ replies: [{ turn: { kind: 'refused' }, inputTokens: 1, seenUrls: [] }] });

      const outcome = await loop.run(runContext());

      expect(outcome).toEqual({
        status: 'failed',
        answer: sentence('failure.model_refused'),
        result: 'failed',
        failureCode: 'model_refused',
      });
    });

    it('[when]:the reply is cut off, [then]:the run fails as context_limit', async () => {
      const { loop } = build({ replies: [{ turn: { kind: 'cut_off' }, inputTokens: 1, seenUrls: [] }] });

      const outcome = await loop.run(runContext());

      expect(outcome).toMatchObject({ status: 'failed', failureCode: 'context_limit' });
    });

    it('[when]:the tool call is cancelled, [then]:the outcome is cancelled with the cancel sentence and the last step', async () => {
      const { loop } = build({ replies: [toolCall('t1')], outcomes: [new RunCancelledError()], lastStep: '클릭' });

      const outcome = await loop.run(runContext());

      expect(outcome).toEqual({
        status: 'cancelled',
        answer: sentenceAfterStep('failure.cancelled', '클릭'),
        result: 'failed',
      });
    });

    it('[when]:the signal is already aborted, [then]:no model call is made', async () => {
      const controller = new AbortController();
      controller.abort();
      const { loop, inputs } = build({ replies: [answer('x')] });

      const outcome = await loop.run(runContext({ signal: controller.signal }));

      expect(outcome).toMatchObject({ status: 'cancelled' });
      expect(inputs).toHaveLength(0);
    });

    it('[when]:a question expires, [then]:the outcome is cancelled with the question_expired sentence', async () => {
      const { loop } = build({ replies: [toolCall('t1', 'ask_user')], outcomes: [new QuestionExpiredError()] });

      const outcome = await loop.run(runContext());

      expect(outcome).toEqual({
        status: 'cancelled',
        answer: sentence('failure.question_expired'),
        result: 'failed',
        failureCode: 'question_expired',
      });
    });

    it('[when]:Kernel is unavailable in a tool, [then]:the run fails with that code and the last step', async () => {
      const { loop } = build({
        replies: [toolCall('t1')],
        outcomes: [new RunFailedError('kernel_unavailable')],
        lastStep: '열기',
      });

      const outcome = await loop.run(runContext());

      expect(outcome).toEqual({
        status: 'failed',
        answer: sentenceAfterStep('failure.kernel_unavailable', '열기'),
        result: 'failed',
        failureCode: 'kernel_unavailable',
      });
    });

    it('[when]:the model call fails the run, [then]:its code is used', async () => {
      const { loop } = build({ replies: [new RunFailedError('model_unavailable')] });

      const outcome = await loop.run(runContext());

      expect(outcome).toMatchObject({ failureCode: 'model_unavailable' });
    });

    it('[when]:an unexpected error happens, [then]:the outcome is internal_error and the cause is logged without user text', async () => {
      const logged = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
      const cause = new TypeError('root cause');
      const { loop } = build({
        replies: [toolCall('t1')],
        outcomes: [new Error('boom', { cause })],
      });

      const outcome = await loop.run(runContext());

      expect(outcome).toEqual({
        status: 'failed',
        answer: sentence('failure.internal_error'),
        result: 'failed',
        failureCode: 'internal_error',
      });
      const line = logged.mock.calls.map((call) => call.join(' ')).join('\n');
      expect(line).toContain('run-1');
      expect(line).toContain('boom');
      expect(line).toContain('TypeError: root cause');
      expect(line).not.toContain('어제 매출');
    });
  });

  describe('history', () => {
    it('[when]:the history is over 30,000 characters, [then]:the oldest messages are dropped until it fits', async () => {
      const message = (role: 'user' | 'assistant', length: number) => ({ role, text: 'a'.repeat(length) });
      const history = [
        message('user', 10_000),
        message('assistant', 10_000),
        message('user', 10_000),
        message('assistant', 1),
      ];
      const { loop, inputs } = build({ replies: [answer('끝')] });

      await loop.run(runContext({ history }));

      expect(inputs[0]).toMatchObject({ kind: 'start', history: history.slice(1) });
    });

    it('[when]:the history is exactly 30,000 characters, [then]:it is kept whole', async () => {
      const history = [
        { role: 'user' as const, text: 'a'.repeat(15_000) },
        { role: 'assistant' as const, text: 'b'.repeat(15_000) },
      ];
      const { loop, inputs } = build({ replies: [answer('끝')] });

      await loop.run(runContext({ history }));

      expect(inputs[0]).toMatchObject({ history });
    });
  });
});

describe('QuestionClock', () => {
  afterEach(() => vi.useRealTimers());

  it('[when]:questions of two runs are answered, [then]:each run counts only its own waiting', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const inner: UserQuestions = {
      ask: async () => {
        vi.advanceTimersByTime(1000);
        return { optionId: 'yes' };
      },
    };
    const clock = new QuestionClock(inner);
    const question: NewQuestion = { kind: 'ask_user', text: '?', options: [] };

    await clock.ask(runContext({ runId: 'a' }), question);
    await clock.ask(runContext({ runId: 'a' }), question);
    await clock.ask(runContext({ runId: 'b' }), question);

    expect(clock.waitedMs('a')).toBe(2000);
    expect(clock.waitedMs('b')).toBe(1000);
  });

  it('[when]:a run is forgotten, [then]:its waited time is cleared', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const clock = new QuestionClock({
      ask: async () => {
        vi.advanceTimersByTime(1000);
        return { optionId: 'yes' };
      },
    });
    await clock.ask(runContext({ runId: 'a' }), { kind: 'ask_user', text: '?', options: [] });

    clock.forget('a');

    expect(clock.waitedMs('a')).toBe(0);
  });

  it('[when]:a question throws, [then]:the time waited is still counted', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const clock = new QuestionClock({
      ask: async () => {
        vi.advanceTimersByTime(500);
        throw new QuestionExpiredError();
      },
    });

    const context = runContext();

    await expect(clock.ask(context, { kind: 'ask_user', text: '?', options: [] })).rejects.toThrow(
      QuestionExpiredError,
    );
    expect(clock.waitedMs('run-1')).toBe(500);
  });
});
