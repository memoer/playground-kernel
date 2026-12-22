import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import {
  BROWSER_PAGES,
  type BrowserPages,
  type BrowserSummary,
} from '@/application/port/outbound/browser-page.port.js';
import { RUN_PORT, type RunPort, type RunRecord } from '@/application/port/outbound/run.port.js';
import type { PermissionLevel } from '@/domain/enums/permission-level.js';
import { KoreaDate } from '@/lib/korea-date.js';
import { AgentLoop } from '@/application/service/agent/agent-loop.js';
import { AgentTextBook } from '@/application/service/agent/agent-text-book.js';
import type { AgentTexts } from '@/application/service/agent/agent-texts.js';
import { LOGIN_DESK, type LoginDesk } from '@/application/service/agent/collaborators.js';
import { EventLog } from '@/application/service/conversation/event-log.js';
import type { RunContext, RunOutcome } from './run-context.js';
import { RunReporter } from './run-reporter.js';
import { ErrorText } from '@/lib/error-text.js';

export interface StartRun {
  conversationId: string;
  userId: string;
  permissionLevel: PermissionLevel;
  clientMessageId: string;
  text: string;
}

export type StartResult =
  | { kind: 'started'; runId: string }
  | { kind: 'repeated'; runId: string }
  | { kind: 'busy'; conversationId: string; runId: string }
  | { kind: 'stopping' };

interface LiveRun {
  runId: string;
  conversationId: string;
  controller: AbortController;
  ending: AbortController;
  done: Promise<void>;
}

@Injectable()
export class RunRegistry {
  private readonly logger = new Logger(RunRegistry.name);
  private readonly live = new Map<string, LiveRun>();
  private readonly reporting = new Set<Promise<void>>();
  private readonly shutdown = new AbortController();
  private stopping = false;

  public constructor(
    @Inject(RUN_PORT) private readonly runs: RunPort,
    private readonly log: EventLog,
    private readonly book: AgentTextBook,
    private readonly loop: AgentLoop,
    @Inject(BROWSER_PAGES) private readonly pages: BrowserPages,
    @Inject(LOGIN_DESK) private readonly login: LoginDesk,
    private readonly reporter: RunReporter,
    private readonly koreaDate: KoreaDate,
    @Optional() private readonly options: { cancelWaitMs?: number; abortWaitMs?: number; reportWaitMs?: number } = {},
  ) {}

  public async start(input: StartRun): Promise<StartResult> {
    if (this.stopping) {
      return { kind: 'stopping' };
    }
    const insertion = await this.runs.insert({
      conversationId: input.conversationId,
      userId: input.userId,
      clientMessageId: input.clientMessageId,
      userText: input.text,
    });
    switch (insertion.kind) {
      case 'repeated':
        return { kind: 'repeated', runId: insertion.run.id };
      case 'busy':
        return { kind: 'busy', conversationId: insertion.run.conversationId, runId: insertion.run.id };
      case 'started':
        if (this.stopping) {
          await this.endUnlaunched(insertion.run);
          return { kind: 'stopping' };
        }
        this.launch(insertion.run, input.permissionLevel);
        return { kind: 'started', runId: insertion.run.id };
      default:
        throw new Error(`unhandled insertion: ${JSON.stringify(insertion satisfies never)}`);
    }
  }

  public cancel(runId: string): void {
    this.live.get(runId)?.controller.abort();
  }

  public async cancelConversation(conversationId: string): Promise<void> {
    const entries = [...this.live.values()].filter((entry) => entry.conversationId === conversationId);
    for (const entry of entries) {
      entry.controller.abort();
    }
    await this.waitForEnds(entries, this.options.cancelWaitMs ?? 10_000, `Conversation ${conversationId}`);
  }

  public async abortAll(): Promise<void> {
    this.stopping = true;
    const entries = [...this.live.values()];
    for (const entry of entries) {
      entry.controller.abort();
    }
    await this.waitForEnds(entries, this.options.abortWaitMs ?? 3_000, 'Shutdown');
    await this.waitForReports(this.options.reportWaitMs ?? 2_000);
  }

  public async interruptLeftovers(): Promise<void> {
    const answer = (await this.book.load()).say('failure.server_restarted');
    const interrupted = await this.runs.updateUnfinishedToInterrupted();
    for (const run of interrupted) {
      await this.guarded(run.id, 'the run_ended event', 'error', () =>
        this.appendInterrupted(run.conversationId, run.id, answer),
      );
    }
  }

  private async endUnlaunched(record: RunRecord): Promise<void> {
    await this.guarded(record.id, 'the interruption', 'error', async () => {
      const answer = (await this.book.load()).say('failure.server_restarted');
      await this.runs.updateToEnded(record.id, {
        status: 'interrupted',
        answer,
        result: 'unknown',
        failureCode: 'server_restarted',
        siteHost: null,
        replayIds: [],
      });
      await this.appendInterrupted(record.conversationId, record.id, answer);
    });
  }

  private async appendInterrupted(conversationId: string, runId: string, answer: string): Promise<void> {
    await this.log.append(conversationId, 'run_ended', {
      runId,
      status: 'interrupted',
      answer,
      failureCode: 'server_restarted',
    });
  }

  private launch(record: RunRecord, permissionLevel: PermissionLevel): void {
    const controller = new AbortController();
    const ending = new AbortController();
    const done = this.execute(record, permissionLevel, controller.signal, ending.signal).finally(() => {
      this.live.delete(record.id);
    });
    this.live.set(record.id, { runId: record.id, conversationId: record.conversationId, controller, ending, done });
  }

  private async waitForReports(limitMs: number): Promise<void> {
    AbortSignal.timeout(limitMs).addEventListener('abort', () => this.shutdown.abort(), { once: true });
    await Promise.all(this.reporting);
    this.shutdown.abort();
  }

  private async waitForEnds(entries: LiveRun[], limitMs: number, what: string): Promise<void> {
    const deadline = AbortSignal.timeout(limitMs);
    const unfinished = new Set(entries);
    const allEnded = Promise.all(
      entries.map((entry) =>
        entry.done
          .catch(() => undefined)
          .then(() => {
            unfinished.delete(entry);
          }),
      ),
    );
    const timedOut = new Promise<void>((resolve) =>
      deadline.addEventListener('abort', () => resolve(), { once: true }),
    );
    await Promise.race([allEnded, timedOut]);
    for (const entry of unfinished) {
      entry.ending.abort();
    }
    if (unfinished.size > 0) {
      const ids = [...unfinished].map((entry) => entry.runId).join(', ');
      this.logger.warn(`${what}: runs ${ids} did not end within ${limitMs} ms; their end steps are told to stop`);
    }
  }

  private async execute(
    record: RunRecord,
    permissionLevel: PermissionLevel,
    signal: AbortSignal,
    endSignal: AbortSignal,
  ): Promise<void> {
    let texts: AgentTexts | null = null;
    let outcome: RunOutcome;
    try {
      await this.log.append(record.conversationId, 'user_message', { text: record.userText });
      await this.log.append(record.conversationId, 'run_started', { runId: record.id });
      texts = await this.book.load();
      const history = await this.historyOf(record.conversationId);
      const run: RunContext = {
        runId: record.id,
        conversationId: record.conversationId,
        userId: record.userId,
        permissionLevel,
        userText: record.userText,
        today: this.koreaDate.describe(),
        history,
        signal,
        texts,
      };
      outcome = await this.loop.run(run);
    } catch (error) {
      this.logger.error(`Run ${record.id} could not work: ${ErrorText.of(error)}`);
      outcome = RunRegistry.internalError(texts);
    }
    await this.end(record, outcome, endSignal);
  }

  private async historyOf(conversationId: string): Promise<RunContext['history']> {
    const exchanges = await this.runs.findHistoryByConversationId(conversationId);
    return exchanges.flatMap((exchange) => [
      { role: 'user' as const, text: exchange.userText },
      { role: 'assistant' as const, text: exchange.answer },
    ]);
  }

  private async end(record: RunRecord, outcome: RunOutcome, endSignal: AbortSignal): Promise<void> {
    const runId = record.id;
    await this.guarded(runId, 'the login desk', 'warn', () => this.login.endRun(runId, endSignal));
    await this.guarded(runId, 'the browser', 'warn', () =>
      this.pages.endRun(runId, outcome.status !== 'failed', endSignal),
    );
    const summary = this.summaryOf(runId);
    await this.guarded(runId, 'the run row', 'error', () =>
      this.runs.updateToEnded(runId, {
        status: outcome.status,
        answer: outcome.answer,
        result: outcome.result,
        failureCode: outcome.failureCode ?? null,
        siteHost: summary?.siteHost ?? null,
        replayIds: summary?.replayIds ?? [],
      }),
    );
    await this.guarded(runId, 'the run_ended event', 'error', () =>
      this.log.append(record.conversationId, 'run_ended', {
        runId,
        status: outcome.status,
        answer: outcome.answer,
        ...(outcome.failureCode ? { failureCode: outcome.failureCode } : {}),
      }),
    );
    const report = this.guarded(runId, 'the report', 'warn', () =>
      this.reporter.report(runId, summary?.sessionId ?? null, this.shutdown.signal),
    );
    this.reporting.add(report);
    report
      .finally(() => this.reporting.delete(report))
      .catch((error: unknown) => this.logger.error(`Run ${runId}: tracking the report failed: ${ErrorText.of(error)}`));
  }

  private summaryOf(runId: string): BrowserSummary | null {
    try {
      return this.pages.summary(runId);
    } catch (error) {
      this.logger.warn(`Run ${runId}: the browser summary failed: ${ErrorText.of(error)}`);
      return null;
    }
  }

  private async guarded(
    runId: string,
    step: string,
    severity: 'warn' | 'error',
    action: () => Promise<unknown>,
  ): Promise<void> {
    try {
      await action();
    } catch (error) {
      this.logger[severity](`Run ${runId}: ${step} failed at the end: ${ErrorText.of(error)}`);
    }
  }

  private static internalError(texts: AgentTexts | null): RunOutcome {
    const fallbackAnswer = '문제가 생겨 작업을 끝내지 못했습니다. 잠시 뒤에 다시 시도해 주세요.';
    return {
      status: 'failed',
      answer: texts?.say('failure.internal_error') ?? fallbackAnswer,
      result: 'failed',
      failureCode: 'internal_error',
    };
  }
}
