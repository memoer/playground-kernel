import Kernel from '@onkernel/sdk';
import { BrowserUnavailableError, type CodeResult } from '@/adapter/outbound/browser/browser-driver.js';
import { KernelUserResources } from './kernel-user-resources.js';

export class KernelErrorTranslator {
  public static unavailable(error: unknown): BrowserUnavailableError {
    if (!(error instanceof Kernel.APIError)) {
      throw error;
    }
    const code = error instanceof Kernel.RateLimitError ? 'browser_limit' : 'kernel_unavailable';
    return new BrowserUnavailableError(code, { cause: error });
  }

  public static lostBrowser(error: unknown): CodeResult {
    if (!(error instanceof Kernel.APIError)) {
      throw error;
    }
    return { ok: false, code: KernelUserResources.isNotFound(error) ? 'browser_gone' : 'connection_lost' };
  }

  public static async ignoreNotFound(call: Promise<unknown>): Promise<void> {
    try {
      await call;
    } catch (error) {
      if (!KernelUserResources.isNotFound(error)) {
        throw KernelErrorTranslator.unavailable(error);
      }
    }
  }
}
