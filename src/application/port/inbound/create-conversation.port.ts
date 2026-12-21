export const CREATE_CONVERSATION = Symbol('CREATE_CONVERSATION');

export interface CreateConversationInput {
  userId: string;
}

export interface CreateConversationResult {
  conversationId: string;
}

export interface CreateConversation {
  execute(input: CreateConversationInput): Promise<CreateConversationResult>;
}
