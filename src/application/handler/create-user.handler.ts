import { Inject, Injectable } from '@nestjs/common';
import {
  EmptyDisplayNameError,
  type CreateUser,
  type CreateUserInput,
  type CreateUserResult,
} from '@/application/port/inbound/create-user.port.js';
import { USER_PORT, type UserPort } from '@/application/port/outbound/user.port.js';
import { AccessKey } from '@/lib/access-key.js';
import { SETTINGS, type Settings } from '@/lib/settings.js';

@Injectable()
export class CreateUserHandler implements CreateUser {
  public constructor(
    @Inject(USER_PORT) private readonly users: UserPort,
    @Inject(SETTINGS) private readonly settings: Pick<Settings, 'appEnv'>,
  ) {}

  public async execute(input: CreateUserInput): Promise<CreateUserResult> {
    const displayName = input.displayName.trim();
    if (displayName === '') {
      throw new EmptyDisplayNameError();
    }
    const accessKey = AccessKey.generate(this.settings.appEnv);
    const user = await this.users.insertDisplayNameAndAccessKeyHash(displayName, AccessKey.hash(accessKey));
    return { userId: user.id, displayName: user.displayName, accessKey };
  }
}
