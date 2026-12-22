import Kernel from '@onkernel/sdk';
import { Inject, Injectable } from '@nestjs/common';
import { z } from 'zod';
import {
  BrowserUnavailableError,
  type BrowserDriver,
  type BrowserSession,
  type CodeResult,
} from '@/adapter/outbound/browser/browser-driver.js';
import { RemoteValue } from '@/adapter/outbound/browser/remote-value.js';
import type { ScreenPoint, TemporaryLink } from '@/application/port/outbound/browser-page.port.js';
import { SETTINGS, type Settings } from '@/settings.js';
import { KERNEL_CLIENT } from './kernel-client.js';
import { KernelUserResources } from './kernel-user-resources.js';

const SEND_ONCE = { maxRetries: 0 };

const screenOffsetSchema = z.object({ x: z.number().transform(Math.round), y: z.number().transform(Math.round) });

function sendOnce(signal?: AbortSignal): { maxRetries: number; signal: AbortSignal | undefined } {
  return { ...SEND_ONCE, signal };
}

function unavailable(error: unknown): BrowserUnavailableError {
  if (!(error instanceof Kernel.APIError)) {
    throw error;
  }
  const code = error instanceof Kernel.RateLimitError ? 'browser_limit' : 'kernel_unavailable';
  return new BrowserUnavailableError(code, { cause: error });
}

async function ignoreNotFound(call: Promise<unknown>): Promise<void> {
  try {
    await call;
  } catch (error) {
    if (!KernelUserResources.isNotFound(error)) {
      throw unavailable(error);
    }
  }
}

class KernelSession implements BrowserSession {
  public constructor(
    private readonly client: Kernel,
    public readonly sessionId: string,
  ) {}

  public async execute(code: string, options?: { repeatable?: boolean; signal?: AbortSignal }): Promise<CodeResult> {
    const codeSeconds = 30;
    try {
      const response = await this.client.browsers.playwright.execute(
        this.sessionId,
        { code, timeout_sec: codeSeconds },
        { ...(options?.repeatable ? {} : SEND_ONCE), signal: options?.signal },
      );
      if (response.success) {
        return { ok: true, value: response.result };
      }
      return { ok: false, code: /timeout/i.test(response.error ?? '') ? 'page_timeout' : 'page_error' };
    } catch (error) {
      return KernelSession.lostBrowser(error);
    }
  }

  public clickMouse(x: number, y: number, signal?: AbortSignal): Promise<CodeResult> {
    return this.atScreenOffset(signal, (offset) => {
      const point = { x: x + offset.x, y: y + offset.y };
      return this.client.browsers.computer.clickMouse(this.sessionId, point, sendOnce(signal));
    });
  }

  public dragMouse(from: ScreenPoint, to: ScreenPoint, signal?: AbortSignal): Promise<CodeResult> {
    return this.atScreenOffset(signal, (offset) => {
      const path = [from, to].map((point) => [point.x + offset.x, point.y + offset.y]);
      return this.client.browsers.computer.dragMouse(this.sessionId, { path }, sendOnce(signal));
    });
  }

  public scrollMouse(x: number, y: number, steps: number, signal?: AbortSignal): Promise<CodeResult> {
    return this.atScreenOffset(signal, (offset) => {
      const scroll = { x: x + offset.x, y: y + offset.y, delta_y: steps };
      return this.client.browsers.computer.scroll(this.sessionId, scroll, sendOnce(signal));
    });
  }

  public typeText(text: string, signal?: AbortSignal): Promise<CodeResult> {
    return KernelSession.asResult(() =>
      this.client.browsers.computer.typeText(this.sessionId, { text }, sendOnce(signal)),
    );
  }

  public async screenshot(signal?: AbortSignal): Promise<string> {
    try {
      const response = await this.client.browsers.computer.captureScreenshot(this.sessionId, undefined, { signal });
      return Buffer.from(await response.arrayBuffer()).toString('base64');
    } catch (error) {
      throw unavailable(error);
    }
  }

  public async liveViewLink(signal?: AbortSignal): Promise<TemporaryLink> {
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
      throw unavailable(error);
    }
  }

  public async startReplay(signal?: AbortSignal): Promise<string> {
    try {
      const replay = await this.client.browsers.replays.start(this.sessionId, {}, { signal });
      return replay.replay_id;
    } catch (error) {
      throw unavailable(error);
    }
  }

  public async stopReplay(replayId: string, signal?: AbortSignal): Promise<void> {
    try {
      await this.client.browsers.replays.stop(replayId, { id_or_name: this.sessionId }, { signal });
    } catch (error) {
      throw unavailable(error);
    }
  }

  public delete(signal?: AbortSignal): Promise<void> {
    return ignoreNotFound(this.client.browsers.deleteByID(this.sessionId, { signal }));
  }

  private async atScreenOffset(
    signal: AbortSignal | undefined,
    send: (offset: ScreenPoint) => Promise<unknown>,
  ): Promise<CodeResult> {
    const measured = await this.execute(
      `return page.evaluate(() => ({
        x: screenX + (outerWidth - innerWidth) / 2,
        y: screenY + outerHeight - innerHeight,
      }));`,
      { repeatable: true, signal },
    );
    if (!measured.ok) {
      return measured;
    }
    const offset = RemoteValue.parse(screenOffsetSchema, measured.value);
    return KernelSession.asResult(() => send(offset));
  }

  private static lostBrowser(error: unknown): CodeResult {
    if (!(error instanceof Kernel.APIError)) {
      throw error;
    }
    return { ok: false, code: KernelUserResources.isNotFound(error) ? 'browser_gone' : 'connection_lost' };
  }

  private static async asResult(call: () => Promise<unknown>): Promise<CodeResult> {
    try {
      return { ok: true, value: await call() };
    } catch (error) {
      return KernelSession.lostBrowser(error);
    }
  }
}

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
      throw unavailable(error);
    }
  }

  public deleteForUser(userId: string, signal?: AbortSignal): Promise<void> {
    const name = KernelUserResources.nameOf(userId);
    return ignoreNotFound(this.client.browsers.deleteByID(name, { signal }));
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
      throw unavailable(error);
    }
    const results = await Promise.allSettled(
      ids.map((id) => ignoreNotFound(this.client.browsers.deleteByID(id, { signal }))),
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
    return ignoreNotFound(this.client.profiles.delete(name));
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
      sendOnce(signal),
    );
    return new KernelSession(this.client, browser.session_id);
  }
}
