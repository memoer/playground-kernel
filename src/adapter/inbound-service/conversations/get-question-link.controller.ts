import { Controller, Get, Header, Inject, NotFoundException, Param, UseGuards } from '@nestjs/common';
import { GET_QUESTION_LINK, type GetQuestionLink } from '@/application/port/inbound/get-question-link.port.js';
import type { UserRecord } from '@/application/port/outbound/user.port.js';
import { AccessKeyGuard } from '../shared/access-key.guard.js';
import { CurrentUser } from '../shared/current-user.decorator.js';
import { UuidParamPipe } from '../shared/uuid-param.pipe.js';

@Controller('conversations/:id/questions/:questionId/link')
@UseGuards(AccessKeyGuard)
export class GetQuestionLinkController {
  public constructor(@Inject(GET_QUESTION_LINK) private readonly getQuestionLink: GetQuestionLink) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  public async handle(
    @CurrentUser() user: UserRecord,
    @Param('id', UuidParamPipe) id: string,
    @Param('questionId', UuidParamPipe) questionId: string,
  ): Promise<{ url: string; expiresAt: string }> {
    const result = await this.getQuestionLink.execute({ userId: user.id, conversationId: id, questionId });
    if (result.status === 'not_found') {
      throw new NotFoundException();
    }
    return { url: result.url, expiresAt: result.expiresAt };
  }
}
