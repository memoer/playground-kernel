import type Kernel from '@onkernel/sdk';
import type { CodeResult } from '@/adapter/outbound/browser/browser-driver.js';
import { KernelErrorTranslator } from './kernel-error-translator.js';

export class KernelPlaywright {
  public constructor(
    private readonly client: Kernel,
    private readonly sessionId: string,
  ) {}

  public async execute(code: string, options?: { repeatable?: boolean; signal?: AbortSignal }): Promise<CodeResult> {
    const codeSeconds = 30;
    try {
      const response = await this.client.browsers.playwright.execute(
        this.sessionId,
        { code, timeout_sec: codeSeconds },
        { ...(options?.repeatable ? {} : { maxRetries: 0 }), signal: options?.signal },
      );
      if (response.success) {
        return { ok: true, value: response.result };
      }
      return { ok: false, code: /timeout/i.test(response.error ?? '') ? 'page_timeout' : 'page_error' };
    } catch (error) {
      return KernelErrorTranslator.lostBrowser(error);
    }
  }
}
