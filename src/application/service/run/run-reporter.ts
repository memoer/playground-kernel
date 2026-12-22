import { Inject, Injectable, Logger } from '@nestjs/common';
import { RUN_PORT } from '@/application/port/outbound/run.port.js';
import type { RunPort, RunRecord } from '@/application/port/outbound/run.port.js';
import { TASK_REPORTS } from '@/application/port/outbound/task-report.port.js';
import type { TaskReports } from '@/application/port/outbound/task-report.port.js';
import type { FailureCode, RunResult } from '@/domain/enums/run-outcome.js';
import { ErrorText } from '@/lib/error-text.js';

@Injectable()
export class RunReporter {
  private readonly logger = new Logger(RunReporter.name);

  public constructor(
    @Inject(RUN_PORT) private readonly runs: RunPort,
    @Inject(TASK_REPORTS) private readonly reports: TaskReports,
  ) {}

  public async report(runId: string, sessionId: string | null = null, signal?: AbortSignal): Promise<void> {
    const run = await this.runs.findById(runId);
    if (!run || !run.endedAt || run.reportedAt || !run.siteHost) {
      return;
    }
    try {
      const taskId = await this.taskFor(run, run.siteHost, sessionId, signal);
      for (const observation of await this.runs.findObservationsByRunId(run.id)) {
        signal?.throwIfAborted();
        await this.reports.reportObservation({ runId: run.id, taskId, ...observation }, signal);
      }
      await this.reports.reportResult(
        {
          runId: run.id,
          taskId,
          result: RunReporter.resultOf(run),
          evidence: RunReporter.evidenceOf(run),
        },
        signal,
      );
    } catch (error) {
      this.logger.warn(`Kernel did not accept the report of run ${run.id}: ${ErrorText.of(error)}`);
      return;
    }
    await this.runs.markReported(run.id);
    if (run.status === 'failed' && sessionId) {
      await this.logBrowserEvents(run, sessionId, signal);
    }
  }

  public async retryUnreported(signal?: AbortSignal): Promise<void> {
    for (const run of await this.runs.findUnreported()) {
      if (signal?.aborted) {
        return;
      }
      await this.report(run.id, null, signal);
    }
  }

  private async taskFor(run: RunRecord, host: string, sessionId: string | null, signal?: AbortSignal): Promise<string> {
    if (run.kernelTaskId) {
      return run.kernelTaskId;
    }
    const taskId = await this.reports.createTask({ runId: run.id, host, sessionId, startedAt: run.createdAt }, signal);
    await this.runs.attachKernelTask(run.id, taskId);
    return taskId;
  }

  private async logBrowserEvents(run: RunRecord, sessionId: string, signal?: AbortSignal): Promise<void> {
    try {
      const counts = await this.reports.countBrowserEvents(sessionId, run.createdAt, signal);
      this.logger.log(`Browser events of failed run ${run.id}: ${JSON.stringify(counts)}`);
    } catch (error) {
      this.logger.warn(`Kernel did not return browser events of run ${run.id}: ${ErrorText.of(error)}`);
    }
  }

  private static resultOf(run: RunRecord): RunResult {
    switch (run.status) {
      case 'completed':
        return run.result ?? 'unknown';
      case 'failed':
        return 'failed';
      default:
        return 'unknown';
    }
  }

  private static evidenceOf(run: RunRecord): string {
    switch (run.status) {
      case 'completed':
        return RunReporter.completedText(run.result);
      case 'failed':
        return `The run failed: ${RunReporter.failureText(run.failureCode)}`;
      case 'cancelled':
        return 'The user cancelled the run before it finished.';
      default:
        return 'The server restarted before the run finished.';
    }
  }

  private static completedText(result: RunResult | null): string {
    switch (result) {
      case 'succeeded':
        return 'The agent finished the task and reported success.';
      case 'failed':
        return 'The agent finished the task and reported that it could not complete it.';
      default:
        return 'The agent finished the task but could not confirm the outcome.';
    }
  }

  private static failureText(code: FailureCode | null): string {
    const failureTexts: Record<FailureCode, string> = {
      kernel_unavailable: 'the cloud browser was not available.',
      browser_limit: 'the cloud browser limit was reached.',
      model_unavailable: 'the language model was not available.',
      model_rejected: 'the language model rejected the request.',
      model_refused: 'the language model refused to continue.',
      turn_limit: 'it reached its step limit.',
      time_limit: 'it reached its time limit.',
      context_limit: 'it reached its context limit.',
      question_expired: 'a question to the user expired without an answer.',
      server_restarted: 'the server restarted.',
      internal_error: 'an internal error occurred.',
    };
    return (code && Object.hasOwn(failureTexts, code) ? failureTexts[code] : null) ?? 'an unexpected error.';
  }
}
