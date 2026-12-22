export const CREATE_CONVERSATION = Symbol('CREATE_CONVERSATION');

export interface CreateConversationInput {
  userId: string;
}

export interface CreateConversationResult {
  conversationId: string;
}

export interface CreateConversation {
  handle(input: CreateConversationInput): Promise<CreateConversationResult>;
}
