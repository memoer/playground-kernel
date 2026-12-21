import { Controller, Inject, Post, UseGuards } from '@nestjs/common';
import {
  CREATE_CONVERSATION,
  type CreateConversation,
  type CreateConversationResult,
} from '@/application/port/inbound/create-conversation.port.js';
import type { UserRecord } from '@/application/port/outbound/user.port.js';
import { AccessKeyGuard } from '../shared/access-key.guard.js';
import { CurrentUser } from '../shared/current-user.decorator.js';

@Controller('conversations')
@UseGuards(AccessKeyGuard)
export class CreateConversationController {
  public constructor(@Inject(CREATE_CONVERSATION) private readonly createConversation: CreateConversation) {}

  @Post()
  public handle(@CurrentUser() user: UserRecord): Promise<CreateConversationResult> {
    return this.createConversation.execute({ userId: user.id });
  }
}
