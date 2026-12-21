import { Controller, Get, Inject, NotFoundException, Param, UseGuards } from '@nestjs/common';
import { GET_CONVERSATION, type GetConversation } from '@/application/port/inbound/get-conversation.port.js';
import type { UserRecord } from '@/application/port/outbound/user.port.js';
import { AccessKeyGuard } from '../shared/access-key.guard.js';
import { CurrentUser } from '../shared/current-user.decorator.js';
import { UuidParamPipe } from '../shared/uuid-param.pipe.js';

@Controller('conversations/:id')
@UseGuards(AccessKeyGuard)
export class GetConversationController {
  public constructor(@Inject(GET_CONVERSATION) private readonly getConversation: GetConversation) {}

  @Get()
  public async handle(
    @CurrentUser() user: UserRecord,
    @Param('id', UuidParamPipe) id: string,
  ): Promise<{ conversationId: string; activeRunId: string | null; openQuestion: object | null; lastSeq: number }> {
    const result = await this.getConversation.execute({ userId: user.id, conversationId: id });
    if (result.status === 'not_found') {
      throw new NotFoundException();
    }
    return {
      conversationId: result.conversationId,
      activeRunId: result.activeRunId,
      openQuestion: result.openQuestion,
      lastSeq: result.lastSeq,
    };
  }
}
