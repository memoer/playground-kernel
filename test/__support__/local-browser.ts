import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import type { BrowserSession, CodeResult } from '@/adapter/outbound/browser/browser-driver.js';

type PageCode = (page: Page, context: BrowserContext, browser: Browser) => Promise<unknown>;

class LocalSession implements BrowserSession {
  public readonly sessionId = 'local-session';

  private static readonly AsyncFunction = Object.getPrototypeOf(async () => undefined).constructor as new (
    ...args: string[]
  ) => PageCode;

  public constructor(
    private readonly page: Page,
    private readonly context: BrowserContext,
    private readonly browser: Browser,
  ) {}

  public async execute(code: string): Promise<CodeResult> {
    try {
      const body = new LocalSession.AsyncFunction('page', 'context', 'browser', code);
      const value = await body(this.page, this.context, this.browser);
      return { ok: true, value };
    } catch (error) {
      if (error instanceof Error && error.name === 'TimeoutError') {
        return { ok: false, code: 'page_timeout' };
      }
      return { ok: false, code: 'page_error' };
    }
  }

  public clickMouse(x: number, y: number): Promise<CodeResult> {
    return this.run(() => this.page.mouse.click(x, y));
  }

  public dragMouse(from: { x: number; y: number }, to: { x: number; y: number }): Promise<CodeResult> {
    return this.run(async () => {
      await this.page.mouse.move(from.x, from.y);
      await this.page.mouse.down();
      await this.page.mouse.move(to.x, to.y);
      await this.page.mouse.up();
    });
  }

  public scrollMouse(x: number, y: number, steps: number): Promise<CodeResult> {
    return this.run(async () => {
      await this.page.mouse.move(x, y);
      await this.page.mouse.wheel(0, steps * 100);
    });
  }

  public typeText(text: string): Promise<CodeResult> {
    return this.run(() => this.page.keyboard.type(text));
  }

  public async screenshot(): Promise<string> {
    return (await this.page.screenshot({ type: 'png' })).toString('base64');
  }

  public liveViewLink(): Promise<{ url: string; expiresAt: string }> {
    return Promise.reject(new Error('live view is not available in a local browser'));
  }

  public startReplay(): Promise<string> {
    return Promise.resolve('local-replay');
  }

  public stopReplay(): Promise<void> {
    return Promise.resolve();
  }

  public async delete(): Promise<void> {
    await this.browser.close();
  }

  private async run(action: () => Promise<unknown>): Promise<CodeResult> {
    try {
      return { ok: true, value: await action() };
    } catch {
      return { ok: false, code: 'page_error' };
    }
  }
}

export async function openLocalSession(): Promise<{
  session: BrowserSession;
  page: Page;
  close: () => Promise<void>;
}> {
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({
    locale: 'ko-KR',
    timezoneId: 'Asia/Seoul',
    viewport: { width: 1280, height: 800 },
  });
  const page = await context.newPage();
  return {
    session: new LocalSession(page, context, browser),
    page,
    close: () => browser.close(),
  };
}
