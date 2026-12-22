import type Kernel from '@onkernel/sdk';
import type { TemporaryLink } from '@/application/port/outbound/browser-page.port.js';
import { KernelErrorTranslator } from './kernel-error-translator.js';

export class KernelLiveView {
  public constructor(
    private readonly client: Kernel,
    private readonly sessionId: string,
  ) {}

  public async createLink(signal?: AbortSignal): Promise<TemporaryLink> {
    const liveViewSeconds = 600;
    try {
      const view = await this.client.browsers.liveView.create(
        this.sessionId,
        { scope: 'control', ttl_seconds: liveViewSeconds },
        { signal },
      );
      const expiresAt = view.expires_at ?? new Date(Date.now() + liveViewSeconds * 1000).toISOString();
      return { url: view.url, expiresAt };
    } catch (error) {
      throw KernelErrorTranslator.unavailable(error);
    }
  }
}
