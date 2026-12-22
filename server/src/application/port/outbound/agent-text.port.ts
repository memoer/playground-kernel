export const AGENT_TEXT_PORT = Symbol('AGENT_TEXT_PORT');

export type AgentWordKind = 'change' | 'read' | 'read_ending' | 'owner';

export interface AgentText {
  key: string;
  content: string;
}

export interface AgentWord {
  kind: AgentWordKind;
  word: string;
}

export interface AgentTextData {
  texts: AgentText[];
  words: AgentWord[];
}

export interface AgentTextPort {
  findAll(): Promise<AgentTextData>;
}
