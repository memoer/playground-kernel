export const ANSWER_QUESTION = Symbol('ANSWER_QUESTION');

export interface AnswerQuestionInput {
  userId: string;
  conversationId: string;
  questionId: string;
  optionId: string;
  text?: string;
}

export type AnswerQuestionResult = {
  status: 'answered' | 'invalid_answer' | 'already_answered' | 'expired' | 'not_found';
};

export interface AnswerQuestion {
  execute(input: AnswerQuestionInput): Promise<AnswerQuestionResult>;
}
