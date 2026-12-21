export const AGENT_TEXT_PORT = Symbol('AGENT_TEXT_PORT');

export type AgentWordKind = 'change' | 'read' | 'read_ending' | 'owner';

export interface AgentTextRow {
  key: string;
  content: string;
}

export interface AgentWordRow {
  kind: AgentWordKind;
  word: string;
}

export interface AgentTextData {
  texts: AgentTextRow[];
  words: AgentWordRow[];
}

export interface AgentTextPort {
  findAll(): Promise<AgentTextData>;
}
