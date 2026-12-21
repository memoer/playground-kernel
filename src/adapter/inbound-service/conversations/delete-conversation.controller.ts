import { Controller, Delete, HttpCode, Inject, NotFoundException, Param, UseGuards } from '@nestjs/common';
import { DELETE_CONVERSATION, type DeleteConversation } from '@/application/port/inbound/delete-conversation.port.js';
import type { UserRecord } from '@/application/port/outbound/user.port.js';
import { AccessKeyGuard } from '../shared/access-key.guard.js';
import { CurrentUser } from '../shared/current-user.decorator.js';
import { UuidParamPipe } from '../shared/uuid-param.pipe.js';

@Controller('conversations/:id')
@UseGuards(AccessKeyGuard)
export class DeleteConversationController {
  public constructor(@Inject(DELETE_CONVERSATION) private readonly deleteConversation: DeleteConversation) {}

  @Delete()
  @HttpCode(204)
  public async handle(@CurrentUser() user: UserRecord, @Param('id', UuidParamPipe) id: string): Promise<void> {
    const result = await this.deleteConversation.execute({ userId: user.id, conversationId: id });
    if (result.status === 'not_found') {
      throw new NotFoundException();
    }
  }
}
