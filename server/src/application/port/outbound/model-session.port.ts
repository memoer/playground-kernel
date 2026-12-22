import type { RunContext } from '@/application/service/run/run-context.js';

export const MODEL_SESSIONS = Symbol('MODEL_SESSIONS');

export type ToolContent = { type: 'text'; text: string } | { type: 'image'; pngBase64: string };

export type ModelInput =
  | { kind: 'start'; history: RunContext['history']; text: string }
  | { kind: 'tool_result'; toolUseId: string; content: ToolContent[]; isError: boolean };

export interface ModelReply {
  turn:
    | { kind: 'tool_call'; toolUseId: string; name: string; input: unknown }
    | { kind: 'answer'; text: string }
    | { kind: 'refused' }
    | { kind: 'cut_off' };
  inputTokens: number;
  seenUrls: string[];
}

export interface ModelSession {
  next(input: ModelInput, signal: AbortSignal): Promise<ModelReply>;
}

export interface ToolDefinition {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface ModelSetup {
  system: string;
  tools: ToolDefinition[];
}

export interface ModelSessions {
  open(setup: ModelSetup): ModelSession;
}
