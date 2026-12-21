import { Controller, Get, Inject, UseGuards } from '@nestjs/common';
import { GET_ME, type GetMe, type GetMeResult } from '@/application/port/inbound/get-me.port.js';
import type { UserRecord } from '@/application/port/outbound/user.port.js';
import { AccessKeyGuard } from '../shared/access-key.guard.js';
import { CurrentUser } from '../shared/current-user.decorator.js';

@Controller('me')
@UseGuards(AccessKeyGuard)
export class GetMeController {
  public constructor(@Inject(GET_ME) private readonly getMe: GetMe) {}

  @Get()
  public handle(@CurrentUser() user: UserRecord): Promise<GetMeResult> {
    return this.getMe.execute({ displayName: user.displayName, permissionLevel: user.permissionLevel });
  }
}
