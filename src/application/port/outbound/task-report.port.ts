import type { BlockSymptom, RunResult } from '@/domain/enums/run-outcome.js';

export const TASK_REPORTS = Symbol('TASK_REPORTS');

export interface TaskStart {
  runId: string;
  host: string;
  sessionId: string | null;
  startedAt: Date;
}

export interface TaskResult {
  runId: string;
  taskId: string;
  result: RunResult;
  evidence: string;
}

export interface TaskObservation {
  runId: string;
  taskId: string;
  n: number;
  symptom: BlockSymptom;
  host: string;
  occurredAt: Date;
}

export interface TaskReports {
  createTask(start: TaskStart, signal?: AbortSignal): Promise<string>;
  reportResult(result: TaskResult, signal?: AbortSignal): Promise<void>;
  reportObservation(observation: TaskObservation, signal?: AbortSignal): Promise<void>;
  countBrowserEvents(sessionId: string, since: Date, signal?: AbortSignal): Promise<Record<string, number>>;
}
