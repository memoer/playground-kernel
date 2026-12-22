import type { PermissionLevel } from '@/domain/enums/permission-level.js';
import type { FailureCode, RunResult } from '@/domain/enums/run-outcome.js';
import type { AgentTexts } from '@/application/service/agent/agent-texts.js';

export interface RunContext {
  runId: string;
  conversationId: string;
  userId: string;
  permissionLevel: PermissionLevel;
  userText: string;
  today: string;
  history: { role: 'user' | 'assistant'; text: string }[];
  signal: AbortSignal;
  texts: AgentTexts;
}

export interface RunOutcome {
  status: 'completed' | 'failed' | 'cancelled';
  answer: string;
  result: RunResult;
  failureCode?: FailureCode;
}

export class RunFailedError extends Error {
  public constructor(
    public readonly code: FailureCode,
    options?: ErrorOptions,
  ) {
    super(code, options);
  }
}

export class RunCancelledError extends Error {}
