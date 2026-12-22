import { Body, Controller, Inject, Put } from '@nestjs/common';
import { z } from 'zod';
import {
  UPDATE_MY_PERMISSION,
  type UpdateMyPermission,
  type UpdateMyPermissionResult,
} from '@/application/port/inbound/update-my-permission.port.js';
import type { UserRecord } from '@/application/port/outbound/user.port.js';
import { CurrentUser } from '@/adapter/inbound-service/shared/current-user.decorator.js';

@Controller('me/permission')
export class UpdateMyPermissionController {
  private static readonly bodySchema = z.object({
    level: z.enum(['ask_every_time', 'ask_before_changes', 'allow_all']),
  });

  public constructor(@Inject(UPDATE_MY_PERMISSION) private readonly updateMyPermission: UpdateMyPermission) {}

  @Put()
  public control(
    @CurrentUser() user: UserRecord,
    @Body({ schema: UpdateMyPermissionController.bodySchema })
    body: z.infer<typeof UpdateMyPermissionController.bodySchema>,
  ): Promise<UpdateMyPermissionResult> {
    return this.updateMyPermission.handle({ userId: user.id, level: body.level });
  }
}
