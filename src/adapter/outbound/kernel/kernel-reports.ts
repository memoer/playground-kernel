import Kernel from '@onkernel/sdk';
import { Inject, Injectable } from '@nestjs/common';
import type {
  TaskObservation,
  TaskReports,
  TaskResult,
  TaskStart,
} from '@/application/port/outbound/task-report.port.js';
import { KERNEL_CLIENT } from './kernel-client.js';

@Injectable()
export class KernelReports implements TaskReports {
  public constructor(@Inject(KERNEL_CLIENT) private readonly client: Kernel) {}

  public async createTask(start: TaskStart, signal?: AbortSignal): Promise<string> {
    const task = await this.client.tasks.create(
      {
        description: `Browser task on ${start.host}`,
        target_website: start.host,
        metadata: { run_id: start.runId },
        started_at: start.startedAt.toISOString(),
        ...(start.sessionId ? { session_ids: [start.sessionId] } : {}),
      },
      { idempotencyKey: `run-${start.runId}-task`, signal },
    );
    return task.id;
  }

  public async reportResult(result: TaskResult, signal?: AbortSignal): Promise<void> {
    await this.client.reports.create(
      {
        task_id: result.taskId,
        type: 'task.result',
        data: { result: result.result, evidence: result.evidence },
      },
      { idempotencyKey: `run-${result.runId}-result`, signal },
    );
  }

  public async reportObservation(observation: TaskObservation, signal?: AbortSignal): Promise<void> {
    const sentences = {
      captcha: `A captcha challenge appeared on ${observation.host}.`,
      access_denied: `The site ${observation.host} denied access.`,
      rate_limited: `The site ${observation.host} limited the request rate.`,
      other: `The site ${observation.host} showed an unexplained block.`,
    };
    await this.client.reports.create(
      {
        task_id: observation.taskId,
        type: 'bot_detection.observation',
        occurred_at: observation.occurredAt.toISOString(),
        data: {
          symptom: observation.symptom,
          attempted_action: 'Work on the user task in the browser',
          observation: sentences[observation.symptom],
        },
      },
      { idempotencyKey: `run-${observation.runId}-observation-${observation.n}`, signal },
    );
  }

  public async countBrowserEvents(
    sessionId: string,
    since: Date,
    signal?: AbortSignal,
  ): Promise<Record<string, number>> {
    const counts: Record<string, number> = {};
    for await (const item of this.client.browsers.telemetry.events(
      sessionId,
      { since: since.toISOString() },
      { signal },
    )) {
      counts[item.event.type] = (counts[item.event.type] ?? 0) + 1;
    }
    return counts;
  }
}
