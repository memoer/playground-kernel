import Kernel from '@onkernel/sdk';
import { Inject, Injectable } from '@nestjs/common';
import {
  BrowserUnavailableError,
  type BrowserDriver,
  type BrowserSession,
} from '@/adapter/outbound/browser/browser-driver.js';
import { SETTINGS, type Settings } from '@/settings.js';
import { KERNEL_CLIENT } from './kernel-client.js';
import { KernelErrorTranslator } from './kernel-error-translator.js';
import { KernelSession } from './kernel-session.js';
import { KernelUserResources } from './kernel-user-resources.js';

@Injectable()
export class KernelBrowsers implements BrowserDriver {
  public constructor(
    @Inject(KERNEL_CLIENT) private readonly client: Kernel,
    @Inject(SETTINGS) private readonly settings: Settings,
  ) {}

  public async create(userId: string, signal?: AbortSignal): Promise<BrowserSession> {
    const name = KernelUserResources.nameOf(userId);
    try {
      const vault = await this.client.vaults.upsert({ name }, { signal });
      await this.ensureProfile(name, signal);
      try {
        return await this.replaceBrowser(name, vault.id, signal);
      } catch (error) {
        if (error instanceof Kernel.RateLimitError || signal?.aborted) {
          throw error;
        }
        return await this.replaceBrowser(name, vault.id, signal);
      }
    } catch (error) {
      throw KernelErrorTranslator.unavailable(error);
    }
  }

  public deleteForUser(userId: string, signal?: AbortSignal): Promise<void> {
    const name = KernelUserResources.nameOf(userId);
    return KernelErrorTranslator.ignoreNotFound(this.client.browsers.deleteByID(name, { signal }));
  }

  public async deleteAll(signal?: AbortSignal): Promise<void> {
    const tags = this.tags();
    const ids: string[] = [];
    try {
      for await (const browser of this.client.browsers.list({ status: 'active', tags }, { signal })) {
        if (browser.tags?.app === tags.app && browser.tags.env === tags.env) {
          ids.push(browser.session_id);
        }
      }
    } catch (error) {
      throw KernelErrorTranslator.unavailable(error);
    }
    const results = await Promise.allSettled(
      ids.map((id) => KernelErrorTranslator.ignoreNotFound(this.client.browsers.deleteByID(id, { signal }))),
    );
    const reasons = results.filter((result) => result.status === 'rejected').map((result) => result.reason as unknown);
    if (reasons.length > 0) {
      throw new BrowserUnavailableError('kernel_unavailable', {
        cause: new AggregateError(reasons, `${reasons.length} of ${ids.length} browsers were not deleted`),
      });
    }
  }

  public deleteProfile(userId: string): Promise<void> {
    const name = KernelUserResources.nameOf(userId);
    return KernelErrorTranslator.ignoreNotFound(this.client.profiles.delete(name));
  }

  private tags(): { app: string; env: string } {
    return { app: 'browser-agent', env: this.settings.appEnv };
  }

  private async ensureProfile(name: string, signal?: AbortSignal): Promise<void> {
    try {
      await this.client.profiles.create({ name }, { signal });
    } catch (error) {
      if (!(error instanceof Kernel.ConflictError)) {
        throw error;
      }
    }
  }

  private async replaceBrowser(name: string, vaultId: string, signal?: AbortSignal): Promise<BrowserSession> {
    try {
      await this.client.browsers.deleteByID(name, { signal });
    } catch (error) {
      if (!KernelUserResources.isNotFound(error)) {
        throw error;
      }
    }
    const browserTimeoutSeconds = 1200;
    const browser = await this.client.browsers.create(
      {
        name,
        profile: { name, save_changes: true },
        vaults: [{ id: vaultId }],
        challenge_handling: { enabled: true },
        proxy: { mode: 'auto' },
        telemetry: { enabled: true },
        location: { locale: 'ko-KR', timezone: 'Asia/Seoul' },
        viewport: { width: 1280, height: 800 },
        start_url: 'about:blank',
        timeout_seconds: browserTimeoutSeconds,
        tags: this.tags(),
      },
      { maxRetries: 0, signal },
    );
    return new KernelSession(this.client, browser.session_id);
  }
}
