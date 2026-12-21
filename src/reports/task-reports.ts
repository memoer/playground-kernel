export const TASK_REPORTS = Symbol('TASK_REPORTS');

export interface TaskReports {
  createTask(input: { runId: string; host: string; sessionId: string | null; startedAt: Date }): Promise<string>;
  reportResult(input: {
    runId: string;
    taskId: string;
    result: 'succeeded' | 'failed' | 'unknown';
    evidence: string;
  }): Promise<void>;
  reportObservation(input: {
    runId: string;
    taskId: string;
    n: number;
    symptom: string;
    host: string;
    occurredAt: Date;
  }): Promise<void>;
  countBrowserEvents(sessionId: string, since: Date): Promise<Record<string, number>>;
}
