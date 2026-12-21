import { Controller, HttpCode, Inject, NotFoundException, Param, Post, UseGuards } from '@nestjs/common';
import { CANCEL_RUN, type CancelRun } from '@/application/port/inbound/cancel-run.port.js';
import type { UserRecord } from '@/application/port/outbound/user.port.js';
import { AccessKeyGuard } from '../shared/access-key.guard.js';
import { CurrentUser } from '../shared/current-user.decorator.js';
import { UuidParamPipe } from '../shared/uuid-param.pipe.js';

@Controller('conversations/:id/runs/:runId/cancel')
@UseGuards(AccessKeyGuard)
export class CancelRunController {
  public constructor(@Inject(CANCEL_RUN) private readonly cancelRun: CancelRun) {}

  @Post()
  @HttpCode(202)
  public async handle(
    @CurrentUser() user: UserRecord,
    @Param('id', UuidParamPipe) id: string,
    @Param('runId', UuidParamPipe) runId: string,
  ): Promise<void> {
    const result = await this.cancelRun.execute({ userId: user.id, conversationId: id, runId });
    if (result.status === 'not_found') {
      throw new NotFoundException();
    }
  }
}
