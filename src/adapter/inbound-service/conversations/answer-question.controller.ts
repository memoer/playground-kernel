import { Body, Controller, HttpCode, Inject, NotFoundException, Param, Post } from '@nestjs/common';
import { z } from 'zod';
import { ANSWER_QUESTION, type AnswerQuestion } from '@/application/port/inbound/answer-question.port.js';
import type { UserRecord } from '@/application/port/outbound/user.port.js';
import { ApiException } from '@/adapter/inbound-service/shared/api-exception.js';
import { CurrentUser } from '@/adapter/inbound-service/shared/current-user.decorator.js';
import { UuidParamPipe } from '@/adapter/inbound-service/shared/uuid-param.pipe.js';

@Controller('conversations/:id/questions/:questionId/answer')
export class AnswerQuestionController {
  private static readonly bodySchema = z.object({ optionId: z.string().min(1), text: z.string().optional() });

  public constructor(@Inject(ANSWER_QUESTION) private readonly answerQuestion: AnswerQuestion) {}

  @Post()
  @HttpCode(200)
  public async control(
    @CurrentUser() user: UserRecord,
    @Param('id', UuidParamPipe) id: string,
    @Param('questionId', UuidParamPipe) questionId: string,
    @Body({ schema: AnswerQuestionController.bodySchema }) body: z.infer<typeof AnswerQuestionController.bodySchema>,
  ): Promise<{ status: 'answered' }> {
    const result = await this.answerQuestion.handle({
      userId: user.id,
      conversationId: id,
      questionId,
      optionId: body.optionId,
      text: body.text,
    });
    switch (result.status) {
      case 'answered':
        return { status: 'answered' };
      case 'invalid_answer':
        throw new ApiException(400, 'INVALID_ANSWER', '고를 수 없는 답이거나 입력이 올바르지 않습니다.');
      case 'already_answered':
        throw new ApiException(409, 'QUESTION_ALREADY_ANSWERED', '이미 다른 답이 전달된 질문입니다.');
      case 'expired':
        throw new ApiException(410, 'QUESTION_EXPIRED', '질문의 답변 시간이 지났습니다.');
      default:
        throw new NotFoundException();
    }
  }
}
