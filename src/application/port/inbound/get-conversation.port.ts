export const GET_CONVERSATION = Symbol('GET_CONVERSATION');

export interface GetConversationInput {
  userId: string;
  conversationId: string;
}

export type GetConversationResult =
  | {
      status: 'found';
      conversationId: string;
      activeRunId: string | null;
      openQuestion: object | null;
      lastSeq: number;
    }
  | { status: 'not_found' };

export interface GetConversation {
  execute(input: GetConversationInput): Promise<GetConversationResult>;
}
