import { Controller, HttpCode, Inject, NotFoundException, Param, Post } from '@nestjs/common';
import { CANCEL_RUN, type CancelRun } from '@/application/port/inbound/cancel-run.port.js';
import type { UserRecord } from '@/application/port/outbound/user.port.js';
import { CurrentUser } from '@/adapter/inbound-service/shared/current-user.decorator.js';
import { UuidParamPipe } from '@/adapter/inbound-service/shared/uuid-param.pipe.js';

@Controller('conversations/:id/runs/:runId/cancel')
export class CancelRunController {
  public constructor(@Inject(CANCEL_RUN) private readonly cancelRun: CancelRun) {}

  @Post()
  @HttpCode(202)
  public async control(
    @CurrentUser() user: UserRecord,
    @Param('id', UuidParamPipe) id: string,
    @Param('runId', UuidParamPipe) runId: string,
  ): Promise<void> {
    const result = await this.cancelRun.handle({ userId: user.id, conversationId: id, runId });
    if (result.status === 'not_found') {
      throw new NotFoundException();
    }
  }
}
