export const CONVERSATION_PORT = Symbol('CONVERSATION_PORT');

export interface StoredConversation {
  id: string;
  userId: string;
  lastEventSeq: number;
  endedAt: Date | null;
}

export interface ConversationPort {
  insertByUserId(userId: string): Promise<string>;
  findByIdAndUserId(id: string, userId: string): Promise<StoredConversation | null>;
  deleteById(id: string): Promise<void>;
}
