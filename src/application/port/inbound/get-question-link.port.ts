export const GET_QUESTION_LINK = Symbol('GET_QUESTION_LINK');

export interface GetQuestionLinkInput {
  userId: string;
  conversationId: string;
  questionId: string;
}

export type GetQuestionLinkResult = { status: 'found'; url: string; expiresAt: string } | { status: 'not_found' };

export interface GetQuestionLink {
  execute(input: GetQuestionLinkInput): Promise<GetQuestionLinkResult>;
}
