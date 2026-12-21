import { Inject, Injectable } from '@nestjs/common';
import type { SendMessage, SendMessageInput, SendMessageResult } from '@/application/port/inbound/send-message.port.js';
import { CONVERSATION_PORT, type ConversationPort } from '@/application/port/outbound/conversation.port.js';
import { RunRegistry } from '@/application/service/run/run-registry.js';

@Injectable()
export class SendMessageHandler implements SendMessage {
  public constructor(
    @Inject(CONVERSATION_PORT) private readonly conversations: ConversationPort,
    private readonly registry: RunRegistry,
  ) {}

  public async execute(input: SendMessageInput): Promise<SendMessageResult> {
    const conversation = await this.conversations.findByIdAndUserId(input.conversationId, input.userId);
    if (!conversation) {
      return { status: 'not_found' };
    }
    const started = await this.registry.start({
      conversationId: conversation.id,
      userId: input.userId,
      permissionLevel: input.permissionLevel,
      clientMessageId: input.clientMessageId,
      text: input.text,
    });
    switch (started.kind) {
      case 'started':
      case 'repeated':
        return { status: 'accepted', runId: started.runId };
      case 'busy':
        return { status: 'run_in_progress', activeConversationId: started.conversationId, activeRunId: started.runId };
      default:
        return { status: 'stopping' };
    }
  }
}
