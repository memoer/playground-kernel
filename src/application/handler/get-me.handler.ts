import { Injectable } from '@nestjs/common';
import type { GetMe, GetMeInput, GetMeResult } from '@/application/port/inbound/get-me.port.js';

@Injectable()
export class GetMeHandler implements GetMe {
  public execute(input: GetMeInput): Promise<GetMeResult> {
    return Promise.resolve({ displayName: input.displayName, permissionLevel: input.permissionLevel });
  }
}
