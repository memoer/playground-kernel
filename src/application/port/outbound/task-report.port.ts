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
  createTask(start: TaskStart): Promise<string>;
  reportResult(result: TaskResult): Promise<void>;
  reportObservation(observation: TaskObservation): Promise<void>;
  countBrowserEvents(sessionId: string, since: Date): Promise<Record<string, number>>;
}
