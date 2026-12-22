import { Controller, Get, Inject, NotFoundException, Param } from '@nestjs/common';
import { GET_CONVERSATION, type GetConversation } from '@/application/port/inbound/get-conversation.port.js';
import type { UserRecord } from '@/application/port/outbound/user.port.js';
import { CurrentUser } from '@/adapter/inbound-service/shared/current-user.decorator.js';
import { UuidParamPipe } from '@/adapter/inbound-service/shared/uuid-param.pipe.js';

@Controller('conversations/:id')
export class GetConversationController {
  public constructor(@Inject(GET_CONVERSATION) private readonly getConversation: GetConversation) {}

  @Get()
  public async control(
    @CurrentUser() user: UserRecord,
    @Param('id', UuidParamPipe) id: string,
  ): Promise<{ conversationId: string; activeRunId: string | null; openQuestion: object | null; lastSeq: number }> {
    const result = await this.getConversation.handle({ userId: user.id, conversationId: id });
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
