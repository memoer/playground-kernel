import { Controller, Delete, HttpCode, Inject, UseGuards } from '@nestjs/common';
import { DELETE_MY_LOGINS, type DeleteMyLogins } from '@/application/port/inbound/delete-my-logins.port.js';
import type { UserRecord } from '@/application/port/outbound/user.port.js';
import { AccessKeyGuard } from '../shared/access-key.guard.js';
import { ApiException } from '../shared/api-exception.js';
import { CurrentUser } from '../shared/current-user.decorator.js';

@Controller('me/logins')
@UseGuards(AccessKeyGuard)
export class DeleteMyLoginsController {
  public constructor(@Inject(DELETE_MY_LOGINS) private readonly deleteMyLogins: DeleteMyLogins) {}

  @Delete()
  @HttpCode(204)
  public async handle(@CurrentUser() user: UserRecord): Promise<void> {
    const result = await this.deleteMyLogins.execute({ userId: user.id });
    if (result.status === 'run_in_progress') {
      throw new ApiException(409, 'RUN_IN_PROGRESS', '작업이 진행 중이라 저장된 로그인을 지울 수 없습니다.');
    }
  }
}
