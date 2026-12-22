import { Controller, Delete, HttpCode, Inject } from '@nestjs/common';
import { DELETE_MY_LOGINS, type DeleteMyLogins } from '@/application/port/inbound/delete-my-logins.port.js';
import type { UserRecord } from '@/application/port/outbound/user.port.js';
import { ApiException } from '@/adapter/inbound-service/shared/api-exception.js';
import { CurrentUser } from '@/adapter/inbound-service/shared/current-user.decorator.js';

@Controller('me/logins')
export class DeleteMyLoginsController {
  public constructor(@Inject(DELETE_MY_LOGINS) private readonly deleteMyLogins: DeleteMyLogins) {}

  @Delete()
  @HttpCode(204)
  public async control(@CurrentUser() user: UserRecord): Promise<void> {
    const result = await this.deleteMyLogins.handle({ userId: user.id });
    if (result.status === 'run_in_progress') {
      throw new ApiException(409, 'RUN_IN_PROGRESS', '작업이 진행 중이라 저장된 로그인을 지울 수 없습니다.');
    }
  }
}
