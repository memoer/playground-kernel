import { Inject, Injectable } from '@nestjs/common';
import type {
  UpdateMyPermission,
  UpdateMyPermissionInput,
  UpdateMyPermissionResult,
} from '@/application/port/inbound/update-my-permission.port.js';
import { USER_PORT, type UserPort } from '@/application/port/outbound/user.port.js';

@Injectable()
export class UpdateMyPermissionHandler implements UpdateMyPermission {
  public constructor(@Inject(USER_PORT) private readonly users: UserPort) {}

  public async execute(input: UpdateMyPermissionInput): Promise<UpdateMyPermissionResult> {
    await this.users.updatePermissionLevelById(input.userId, input.level);
    return { permissionLevel: input.level };
  }
}
