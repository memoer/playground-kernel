import Kernel from '@onkernel/sdk';
import type { Settings } from '@/settings.js';

export const KERNEL_CLIENT = Symbol('KERNEL_CLIENT');

export class KernelClientFactory {
  public static create(settings: Settings, baseURL?: string): Kernel {
    return new Kernel({
      apiKey: settings.kernelApiKey,
      projectID: settings.kernelProjectId,
      logLevel: 'warn',
      timeout: 40_000,
      ...(baseURL ? { baseURL } : {}),
    });
  }
}
