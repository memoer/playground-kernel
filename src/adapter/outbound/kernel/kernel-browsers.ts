import Kernel from '@onkernel/sdk';
import { Inject, Injectable } from '@nestjs/common';
import {
  BrowserUnavailableError,
  type BrowserDriver,
  type BrowserSession,
  type CodeResult,
} from '@/adapter/outbound/browser/browser-driver.js';
import type { ScreenPoint, TemporaryLink } from '@/application/port/outbound/browser-page.port.js';
import { SETTINGS, type Settings } from '@/lib/settings.js';
import { KERNEL_CLIENT } from './kernel-client.js';

const SEND_ONCE = { maxRetries: 0 };

function isNotFound(error: unknown): boolean {
  return error instanceof Kernel.NotFoundError;
}

function unavailable(error: unknown): BrowserUnavailableError {
  if (error instanceof Kernel.RateLimitError) {
    return new BrowserUnavailableError('browser_limit');
  }
  return new BrowserUnavailableError('kernel_unavailable');
}

async function ignoreNotFound(call: Promise<unknown>): Promise<void> {
  try {
    await call;
  } catch (error) {
    if (!isNotFound(error)) {
      throw unavailable(error);
    }
  }
}

async function asResult(call: () => Promise<unknown>): Promise<CodeResult> {
  try {
    return { ok: true, value: await call() };
  } catch (error) {
    return { ok: false, code: isNotFound(error) ? 'browser_gone' : 'connection_lost' };
  }
}

class KernelSession implements BrowserSession {
  public constructor(
    private readonly client: Kernel,
    public readonly sessionId: string,
  ) {}

  public async execute(code: string, options?: { repeatable?: boolean }): Promise<CodeResult> {
    const codeSeconds = 30;
    try {
      const response = await this.client.browsers.playwright.execute(
        this.sessionId,
        { code, timeout_sec: codeSeconds },
        options?.repeatable ? {} : SEND_ONCE,
      );
      if (response.success) {
        return { ok: true, value: response.result };
      }
      return { ok: false, code: /timeout/i.test(response.error ?? '') ? 'page_timeout' : 'page_error' };
    } catch (error) {
      return { ok: false, code: isNotFound(error) ? 'browser_gone' : 'connection_lost' };
    }
  }

  public clickMouse(x: number, y: number): Promise<CodeResult> {
    return asResult(() => this.client.browsers.computer.clickMouse(this.sessionId, { x, y }, SEND_ONCE));
  }

  public dragMouse(from: ScreenPoint, to: ScreenPoint): Promise<CodeResult> {
    const path = [
      [from.x, from.y],
      [to.x, to.y],
    ];
    return asResult(() => this.client.browsers.computer.dragMouse(this.sessionId, { path }, SEND_ONCE));
  }

  public scrollMouse(x: number, y: number, steps: number): Promise<CodeResult> {
    return asResult(() => this.client.browsers.computer.scroll(this.sessionId, { x, y, delta_y: steps }, SEND_ONCE));
  }

  public typeText(text: string): Promise<CodeResult> {
    return asResult(() => this.client.browsers.computer.typeText(this.sessionId, { text }, SEND_ONCE));
  }

  public async screenshot(): Promise<string> {
    try {
      const response = await this.client.browsers.computer.captureScreenshot(this.sessionId);
      return Buffer.from(await response.arrayBuffer()).toString('base64');
    } catch (error) {
      throw unavailable(error);
    }
  }

  public async liveViewLink(): Promise<TemporaryLink> {
    const liveViewSeconds = 600;
    try {
      const view = await this.client.browsers.liveView.create(this.sessionId, {
        scope: 'control',
        ttl_seconds: liveViewSeconds,
      });
      const expiresAt = view.expires_at ?? new Date(Date.now() + liveViewSeconds * 1000).toISOString();
      return { url: view.url, expiresAt };
    } catch (error) {
      throw unavailable(error);
    }
  }

  public async startReplay(): Promise<string> {
    try {
      const replay = await this.client.browsers.replays.start(this.sessionId);
      return replay.replay_id;
    } catch (error) {
      throw unavailable(error);
    }
  }

  public async stopReplay(replayId: string): Promise<void> {
    try {
      await this.client.browsers.replays.stop(replayId, { id_or_name: this.sessionId });
    } catch (error) {
      throw unavailable(error);
    }
  }

  public delete(): Promise<void> {
    return ignoreNotFound(this.client.browsers.deleteByID(this.sessionId));
  }
}

@Injectable()
export class KernelBrowsers implements BrowserDriver {
  public constructor(
    @Inject(KERNEL_CLIENT) private readonly client: Kernel,
    @Inject(SETTINGS) private readonly settings: Settings,
  ) {}

  public async create(userId: string): Promise<BrowserSession> {
    const name = KernelBrowsers.nameOf(userId);
    try {
      const vault = await this.client.vaults.upsert({ name });
      await this.ensureProfile(name);
      try {
        return await this.replaceBrowser(name, vault.id);
      } catch (error) {
        if (error instanceof Kernel.RateLimitError) {
          throw error;
        }
        return await this.replaceBrowser(name, vault.id);
      }
    } catch (error) {
      throw unavailable(error);
    }
  }

  public deleteForUser(userId: string): Promise<void> {
    return ignoreNotFound(this.client.browsers.deleteByID(KernelBrowsers.nameOf(userId)));
  }

  public async deleteAll(): Promise<void> {
    const tags = { app: 'browser-agent', env: this.settings.appEnv };
    const ids: string[] = [];
    try {
      for await (const browser of this.client.browsers.list({ status: 'active', tags })) {
        if (browser.tags?.app === tags.app && browser.tags.env === tags.env) {
          ids.push(browser.session_id);
        }
      }
    } catch (error) {
      throw unavailable(error);
    }
    const results = await Promise.allSettled(ids.map((id) => ignoreNotFound(this.client.browsers.deleteByID(id))));
    if (results.some((result) => result.status === 'rejected')) {
      throw new BrowserUnavailableError('kernel_unavailable');
    }
  }

  public deleteProfile(userId: string): Promise<void> {
    return ignoreNotFound(this.client.profiles.delete(KernelBrowsers.nameOf(userId)));
  }

  private static nameOf(userId: string): string {
    return `user-${userId}`;
  }

  private async ensureProfile(name: string): Promise<void> {
    try {
      await this.client.profiles.create({ name });
    } catch (error) {
      if (!(error instanceof Kernel.ConflictError)) {
        throw error;
      }
    }
  }

  private async replaceBrowser(name: string, vaultId: string): Promise<BrowserSession> {
    const browserTimeoutSeconds = 1200;
    try {
      await this.client.browsers.deleteByID(name);
    } catch (error) {
      if (!isNotFound(error)) {
        throw error;
      }
    }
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
        tags: { app: 'browser-agent', env: this.settings.appEnv },
      },
      SEND_ONCE,
    );
    return new KernelSession(this.client, browser.session_id);
  }
}
