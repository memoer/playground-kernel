import Kernel from '@onkernel/sdk';
import type { Settings } from '@/lib/settings.js';

export const KERNEL_CLIENT = Symbol('KERNEL_CLIENT');

export function createKernelClient(settings: Settings, baseURL?: string): Kernel {
  return new Kernel({
    apiKey: settings.kernelApiKey,
    projectID: settings.kernelProjectId,
    logLevel: 'warn',
    timeout: 40_000,
    ...(baseURL ? { baseURL } : {}),
  });
}
