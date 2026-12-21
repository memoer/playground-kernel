import { Body, Controller, Inject, Put, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import {
  UPDATE_MY_PERMISSION,
  type UpdateMyPermission,
  type UpdateMyPermissionResult,
} from '@/application/port/inbound/update-my-permission.port.js';
import type { UserRecord } from '@/application/port/outbound/user.port.js';
import { AccessKeyGuard } from '../shared/access-key.guard.js';
import { CurrentUser } from '../shared/current-user.decorator.js';

const bodySchema = z.object({ level: z.enum(['ask_every_time', 'ask_before_changes', 'allow_all']) });

@Controller('me/permission')
@UseGuards(AccessKeyGuard)
export class UpdateMyPermissionController {
  public constructor(@Inject(UPDATE_MY_PERMISSION) private readonly updateMyPermission: UpdateMyPermission) {}

  @Put()
  public handle(
    @CurrentUser() user: UserRecord,
    @Body({ schema: bodySchema }) body: z.infer<typeof bodySchema>,
  ): Promise<UpdateMyPermissionResult> {
    return this.updateMyPermission.execute({ userId: user.id, level: body.level });
  }
}
