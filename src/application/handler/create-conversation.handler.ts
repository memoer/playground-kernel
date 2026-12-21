import { Inject, Injectable } from '@nestjs/common';
import type {
  CreateConversation,
  CreateConversationInput,
  CreateConversationResult,
} from '@/application/port/inbound/create-conversation.port.js';
import { CONVERSATION_PORT, type ConversationPort } from '@/application/port/outbound/conversation.port.js';

@Injectable()
export class CreateConversationHandler implements CreateConversation {
  public constructor(@Inject(CONVERSATION_PORT) private readonly conversations: ConversationPort) {}

  public async execute(input: CreateConversationInput): Promise<CreateConversationResult> {
    return { conversationId: await this.conversations.insertByUserId(input.userId) };
  }
}
