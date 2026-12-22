import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  MODEL_SESSIONS,
  type ModelInput,
  type ModelReply,
  type ModelSessions,
  type ToolContent,
} from '@/application/port/outbound/model-session.port.js';
import type { FailureCode } from '@/domain/enums/run-outcome.js';
import { RunCancelledError } from '@/application/service/run/run-cancelled-error.js';
import { RunFailedError } from '@/application/service/run/run-failed-error.js';
import type { RunContext, RunOutcome } from '@/application/service/run/run-context.js';
import { QuestionExpiredError, type NewQuestion, type UserAnswer, type UserQuestions } from './collaborators.js';
import { ToolRunners, type ToolRunner } from './tool-runner.js';
import { ErrorText } from '@/lib/error-text.js';

export class QuestionClock implements UserQuestions {
  private readonly waited = new Map<string, number>();

  public constructor(private readonly inner: UserQuestions) {}

  public async ask(run: RunContext, question: NewQuestion): Promise<UserAnswer> {
    const startedAt = Date.now();
    try {
      return await this.inner.ask(run, question);
    } finally {
      this.waited.set(run.runId, this.waitedMs(run.runId) + Date.now() - startedAt);
    }
  }

  public waitedMs(runId: string): number {
    return this.waited.get(runId) ?? 0;
  }

  public forget(runId: string): void {
    this.waited.delete(runId);
  }
}

@Injectable()
export class AgentLoop {
  private readonly logger = new Logger(AgentLoop.name);

  public constructor(
    @Inject(MODEL_SESSIONS) private readonly sessions: ModelSessions,
    private readonly runners: ToolRunners,
    private readonly clock: QuestionClock,
  ) {}

  public async run(run: RunContext): Promise<RunOutcome> {
    const startedAt = Date.now();
    let runner: ToolRunner | null = null;
    try {
      runner = this.runners.forRun(run);
      const session = this.sessions.open({ system: run.texts.system, tools: run.texts.tools() });

      let input: ModelInput = {
        kind: 'start',
        history: this.recentHistory(run.history),
        text: run.texts.firstMessage(run),
      };
      let calls = 0;
      let reminded = false;
      for (;;) {
        this.throwIfOver(run, startedAt, null);

        const reply = await session.next(input, run.signal);
        runner.noteSeenUrls(reply.seenUrls);
        const turn = reply.turn;
        switch (turn.kind) {
          case 'answer':
            return { status: 'completed', answer: turn.text, result: 'unknown' };
          case 'refused':
            throw new RunFailedError('model_refused');
          case 'cut_off':
            throw new RunFailedError('context_limit');
          case 'tool_call':
            break;
          default:
            throw new Error(`unhandled turn: ${JSON.stringify(turn satisfies never)}`);
        }

        calls += 1;
        this.throwIfOver(run, startedAt, { calls, inputTokens: reply.inputTokens });

        const outcome = await runner.run(turn.name, turn.input);
        if (outcome.finish !== undefined) {
          return { status: 'completed', answer: outcome.finish.answer, result: outcome.finish.result };
        }

        const remind: boolean = !reminded && this.reminderDue(calls, reply);
        reminded ||= remind;
        const content: ToolContent[] = remind
          ? [...outcome.content, { type: 'text', text: run.texts.say('reminder.finish_now') }]
          : outcome.content;
        input = { kind: 'tool_result', toolUseId: turn.toolUseId, content, isError: outcome.isError };
      }
    } catch (error) {
      return this.ending(run, error, runner?.lastStep ?? null);
    } finally {
      this.clock.forget(run.runId);
    }
  }

  private throwIfOver(run: RunContext, startedAt: number, call: { calls: number; inputTokens: number } | null): void {
    const timeLimitMs = 60 * 60_000;
    const hardTokenLimit = 150_000;
    const callLimit = 40;
    if (run.signal.aborted) {
      throw new RunCancelledError();
    } else if (Date.now() - startedAt - this.clock.waitedMs(run.runId) > timeLimitMs) {
      throw new RunFailedError('time_limit');
    } else if (call !== null && call.inputTokens >= hardTokenLimit) {
      throw new RunFailedError('context_limit');
    } else if (call !== null && call.calls > callLimit) {
      throw new RunFailedError('turn_limit');
    }
  }

  private reminderDue(calls: number, reply: ModelReply): boolean {
    const reminderCall = 37;
    const reminderTokens = 120_000;
    return calls >= reminderCall || reply.inputTokens >= reminderTokens;
  }

  private recentHistory(history: RunContext['history']): RunContext['history'] {
    const maxCharacters = 30_000;
    let total = 0;
    let keptFrom = history.length;
    for (let index = history.length - 1; index >= 0; index -= 1) {
      total += history[index]?.text.length ?? 0;
      if (total > maxCharacters) {
        break;
      }
      keptFrom = index;
    }
    return history.slice(keptFrom);
  }

  private ending(run: RunContext, error: unknown, lastStep: string | null): RunOutcome {
    if (error instanceof RunCancelledError) {
      return this.outcome(run, 'cancelled', 'cancelled', lastStep);
    } else if (error instanceof QuestionExpiredError) {
      return this.outcome(run, 'cancelled', 'question_expired', lastStep);
    } else if (error instanceof RunFailedError) {
      return this.outcome(run, 'failed', error.code, lastStep);
    } else {
      this.logger.error(`Run ${run.runId} ended with an unexpected error: ${ErrorText.of(error)}`);
      return this.outcome(run, 'failed', 'internal_error', lastStep);
    }
  }

  private outcome(
    run: RunContext,
    status: 'failed' | 'cancelled',
    code: FailureCode | 'cancelled',
    lastStep: string | null,
  ): RunOutcome {
    const sentence = run.texts.say(`failure.${code}`);
    const answer =
      lastStep === null ? sentence : `${sentence} ${run.texts.say('failure.last_step', { step: lastStep })}`;
    return code === 'cancelled'
      ? { status, answer, result: 'failed' }
      : { status, answer, result: 'failed', failureCode: code };
  }
}
