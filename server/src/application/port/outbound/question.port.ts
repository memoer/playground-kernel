export const QUESTION_PORT = Symbol('QUESTION_PORT');

export type QuestionStatus = 'pending' | 'answered' | 'expired' | 'cancelled';

export interface NewStoredQuestion {
  id: string;
  runId: string;
  kind: string;
  payload: object;
  expiresAt: Date;
}

export interface StoredQuestion {
  id: string;
  runId: string;
  conversationId: string;
  userId: string;
  kind: string;
  payload: object;
  answer: object | null;
  status: QuestionStatus;
  expiresAt: Date;
}

export interface QuestionPort {
  insert(question: NewStoredQuestion): Promise<void>;
  findById(questionId: string): Promise<StoredQuestion | null>;
  findAllPending(): Promise<StoredQuestion[]>;
  findPendingByConversationId(conversationId: string): Promise<StoredQuestion | null>;
  updateToAnswered(questionId: string, answer: object): Promise<boolean>;
  updateToClosed(questionId: string, status: 'expired' | 'cancelled'): Promise<boolean>;
}
