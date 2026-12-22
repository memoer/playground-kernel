import type { BlockSymptom, FailureCode, RunResult, RunStatus } from '@/domain/enums/run-outcome.js';

export const RUN_PORT = Symbol('RUN_PORT');

export interface RunRecord {
  id: string;
  conversationId: string;
  userId: string;
  clientMessageId: string;
  userText: string;
  answer: string | null;
  status: RunStatus;
  result: RunResult | null;
  failureCode: FailureCode | null;
  siteHost: string | null;
  replayIds: string[];
  kernelTaskId: string | null;
  reportedAt: Date | null;
  createdAt: Date;
  endedAt: Date | null;
}

export interface NewRun {
  conversationId: string;
  userId: string;
  clientMessageId: string;
  userText: string;
}

export type RunInsertion =
  { kind: 'started'; run: RunRecord } | { kind: 'repeated'; run: RunRecord } | { kind: 'busy'; run: RunRecord };

export interface EndedRun {
  status: 'completed' | 'failed' | 'cancelled' | 'interrupted';
  answer: string;
  result: RunResult;
  failureCode: FailureCode | null;
  siteHost: string | null;
  replayIds: string[];
}

export interface RunExchange {
  userText: string;
  answer: string;
}

export interface RunObservation {
  n: number;
  symptom: BlockSymptom;
  host: string;
  occurredAt: Date;
}

export interface InterruptedRun {
  id: string;
  conversationId: string;
}

export interface RunPort {
  insert(run: NewRun): Promise<RunInsertion>;
  findActiveByUserId(userId: string): Promise<RunRecord | null>;
  findById(runId: string): Promise<RunRecord | null>;
  findHistoryByConversationId(conversationId: string): Promise<RunExchange[]>;
  findObservationsByRunId(runId: string): Promise<RunObservation[]>;
  findUnreported(): Promise<RunRecord[]>;
  recordObservation(runId: string, host: string, symptom: BlockSymptom): Promise<void>;
  updateStatus(runId: string, status: 'running' | 'waiting_for_user'): Promise<boolean>;
  updateToEnded(runId: string, ended: EndedRun): Promise<boolean>;
  updateUnfinishedToInterrupted(): Promise<InterruptedRun[]>;
  attachKernelTask(runId: string, taskId: string): Promise<void>;
  markReported(runId: string): Promise<void>;
}
