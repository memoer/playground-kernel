import Kernel from '@onkernel/sdk';
import { Inject, Injectable } from '@nestjs/common';
import { KERNEL_CLIENT } from './kernel-client.js';
import { KernelErrorTranslator } from './kernel-error-translator.js';
import { KernelUserResources } from './kernel-user-resources.js';

@Injectable()
export class KernelProfiles {
  public constructor(@Inject(KERNEL_CLIENT) private readonly client: Kernel) {}

  public async ensure(userId: string, signal?: AbortSignal): Promise<void> {
    const name = KernelUserResources.nameOf(userId);
    try {
      await this.client.profiles.create({ name }, { signal });
    } catch (error) {
      if (!(error instanceof Kernel.ConflictError)) {
        throw error;
      }
    }
  }

  public delete(userId: string): Promise<void> {
    const name = KernelUserResources.nameOf(userId);
    return KernelErrorTranslator.ignoreNotFound(this.client.profiles.delete(name));
  }
}
