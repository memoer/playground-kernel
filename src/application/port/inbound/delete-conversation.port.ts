export const DELETE_CONVERSATION = Symbol('DELETE_CONVERSATION');

export interface DeleteConversationInput {
  userId: string;
  conversationId: string;
}

export type DeleteConversationResult = { status: 'deleted' } | { status: 'not_found' };

export interface DeleteConversation {
  execute(input: DeleteConversationInput): Promise<DeleteConversationResult>;
}
