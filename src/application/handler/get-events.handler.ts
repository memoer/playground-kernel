import { Inject, Injectable } from '@nestjs/common';
import type { GetEvents, GetEventsInput, GetEventsResult } from '@/application/port/inbound/get-events.port.js';
import { CONVERSATION_PORT, type ConversationPort } from '@/application/port/outbound/conversation.port.js';
import { EventLog } from '@/application/service/conversation/event-log.js';

@Injectable()
export class GetEventsHandler implements GetEvents {
  public constructor(
    @Inject(CONVERSATION_PORT) private readonly conversations: ConversationPort,
    private readonly log: EventLog,
  ) {}

  public async execute(input: GetEventsInput): Promise<GetEventsResult> {
    const conversation = await this.conversations.findByIdAndUserId(input.conversationId, input.userId);
    if (!conversation) {
      return { status: 'not_found' };
    }
    const pageSize = 200;
    return { status: 'found', events: await this.log.after(conversation.id, input.after, pageSize) };
  }
}
