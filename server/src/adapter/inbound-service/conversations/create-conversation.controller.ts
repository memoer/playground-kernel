import { Controller, Inject, Post } from '@nestjs/common';
import {
  CREATE_CONVERSATION,
  type CreateConversation,
  type CreateConversationResult,
} from '@/application/port/inbound/create-conversation.port.js';
import type { UserRecord } from '@/application/port/outbound/user.port.js';
import { CurrentUser } from '@/adapter/inbound-service/shared/current-user.decorator.js';

@Controller('conversations')
export class CreateConversationController {
  public constructor(@Inject(CREATE_CONVERSATION) private readonly createConversation: CreateConversation) {}

  @Post()
  public control(@CurrentUser() user: UserRecord): Promise<CreateConversationResult> {
    return this.createConversation.handle({ userId: user.id });
  }
}
