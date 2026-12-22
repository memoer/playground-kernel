import { Controller, Delete, HttpCode, Inject, NotFoundException, Param } from '@nestjs/common';
import { DELETE_CONVERSATION, type DeleteConversation } from '@/application/port/inbound/delete-conversation.port.js';
import type { UserRecord } from '@/application/port/outbound/user.port.js';
import { CurrentUser } from '@/adapter/inbound-service/shared/current-user.decorator.js';
import { UuidParamPipe } from '@/adapter/inbound-service/shared/uuid-param.pipe.js';

@Controller('conversations/:id')
export class DeleteConversationController {
  public constructor(@Inject(DELETE_CONVERSATION) private readonly deleteConversation: DeleteConversation) {}

  @Delete()
  @HttpCode(204)
  public async control(@CurrentUser() user: UserRecord, @Param('id', UuidParamPipe) id: string): Promise<void> {
    const result = await this.deleteConversation.handle({ userId: user.id, conversationId: id });
    if (result.status === 'not_found') {
      throw new NotFoundException();
    }
  }
}
