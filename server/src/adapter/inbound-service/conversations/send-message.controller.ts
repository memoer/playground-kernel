import { Body, Controller, HttpCode, Inject, NotFoundException, Param, Post, Res } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { Response } from 'express';
import { z } from 'zod';
import { SEND_MESSAGE, type SendMessage } from '@/application/port/inbound/send-message.port.js';
import type { UserRecord } from '@/application/port/outbound/user.port.js';
import { ApiException } from '@/adapter/inbound-service/shared/api-exception.js';
import { CurrentUser } from '@/adapter/inbound-service/shared/current-user.decorator.js';
import { RequestLimits } from '@/adapter/inbound-service/shared/request-limits.js';
import { UuidParamPipe } from '@/adapter/inbound-service/shared/uuid-param.pipe.js';

@Throttle({ default: { ttl: RequestLimits.WINDOW_MS, limit: RequestLimits.SEND_MESSAGE } })
@Controller('conversations/:id/messages')
export class SendMessageController {
  private static readonly bodySchema = z.object({
    clientMessageId: z.string().trim().min(1).max(100),
    text: z.string().trim().min(1).max(4000),
  });

  public constructor(@Inject(SEND_MESSAGE) private readonly sendMessage: SendMessage) {}

  @Post()
  @HttpCode(202)
  public async control(
    @CurrentUser() user: UserRecord,
    @Param('id', UuidParamPipe) id: string,
    @Body({ schema: SendMessageController.bodySchema }) body: z.infer<typeof SendMessageController.bodySchema>,
    @Res({ passthrough: true }) response: Response,
  ): Promise<object> {
    const result = await this.sendMessage.handle({
      userId: user.id,
      permissionLevel: user.permissionLevel,
      conversationId: id,
      clientMessageId: body.clientMessageId,
      text: body.text,
    });
    switch (result.status) {
      case 'accepted':
        return { runId: result.runId };
      case 'run_in_progress':
        response.status(409);
        return {
          code: 'RUN_IN_PROGRESS',
          message: '이미 진행 중인 작업이 있습니다.',
          activeConversationId: result.activeConversationId,
          activeRunId: result.activeRunId,
        };
      case 'stopping':
        throw new ApiException(503, 'SERVER_STOPPING', '서버가 종료되는 중입니다. 잠시 뒤에 다시 시도해 주세요.');
      default:
        throw new NotFoundException();
    }
  }
}
