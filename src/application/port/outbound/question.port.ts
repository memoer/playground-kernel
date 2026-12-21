export const QUESTION_PORT = Symbol('QUESTION_PORT');

export type QuestionStatus = 'pending' | 'answered' | 'expired' | 'cancelled';

export interface NewQuestionRow {
  id: string;
  runId: string;
  kind: string;
  payload: object;
  expiresAt: Date;
}

export interface QuestionRow {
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
  insert(question: NewQuestionRow): Promise<void>;
  findById(questionId: string): Promise<QuestionRow | null>;
  findAllPending(): Promise<QuestionRow[]>;
  findPendingByConversationId(conversationId: string): Promise<QuestionRow | null>;
  updateToAnswered(questionId: string, answer: object): Promise<boolean>;
  updateToClosed(questionId: string, status: 'expired' | 'cancelled'): Promise<boolean>;
}
