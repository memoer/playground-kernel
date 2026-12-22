import { Controller, Get, Header, Inject, NotFoundException, Param } from '@nestjs/common';
import { GET_QUESTION_LINK, type GetQuestionLink } from '@/application/port/inbound/get-question-link.port.js';
import type { UserRecord } from '@/application/port/outbound/user.port.js';
import { CurrentUser } from '@/adapter/inbound-service/shared/current-user.decorator.js';
import { UuidParamPipe } from '@/adapter/inbound-service/shared/uuid-param.pipe.js';

@Controller('conversations/:id/questions/:questionId/link')
export class GetQuestionLinkController {
  public constructor(@Inject(GET_QUESTION_LINK) private readonly getQuestionLink: GetQuestionLink) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  public async control(
    @CurrentUser() user: UserRecord,
    @Param('id', UuidParamPipe) id: string,
    @Param('questionId', UuidParamPipe) questionId: string,
  ): Promise<{ url: string; expiresAt: string }> {
    const result = await this.getQuestionLink.handle({ userId: user.id, conversationId: id, questionId });
    if (result.status === 'not_found') {
      throw new NotFoundException();
    }
    return { url: result.url, expiresAt: result.expiresAt };
  }
}
