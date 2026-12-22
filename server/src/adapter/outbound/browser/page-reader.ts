import { createHash } from 'node:crypto';
import { setTimeout } from 'node:timers/promises';
import { z } from 'zod';
import type { PageView } from '@/application/port/outbound/browser-page.port.js';
import { PageReadError } from '@/application/port/outbound/page-read-error.js';
import { SecretOnPageError } from '@/application/port/outbound/secret-on-page-error.js';
import type { BrowserSession, SecretGate } from './browser-driver.js';
import { EMPTY_ALL_FRAMES } from './guarded-fields.js';
import { PageStatusClassifier } from './page-status.js';
import { RemoteValue } from './remote-value.js';

const rawRead = z.discriminatedUnion('unverified', [
  z.object({ unverified: z.literal(true) }),
  z.object({
    unverified: z.literal(false),
    url: z.string(),
    title: z.string(),
    text: z.string(),
    links: z.array(z.string()),
    responseStatus: z.number(),
    captchaShown: z.boolean(),
  }),
]);
type RawRead = z.infer<typeof rawRead>;

const fingerprintState = z.object({ unverified: z.boolean(), tabs: z.number(), url: z.string(), text: z.string() });
const lookShot = z.object({ unverified: z.boolean(), png: z.string() });

export class PageReader implements SecretGate {
  private locked = false;

  public constructor(
    private readonly session: BrowserSession,
    private readonly options: { captchaWaitMs?: number; captchaPollMs?: number } = {},
  ) {}

  public lock(): void {
    this.locked = true;
  }

  public unlock(): void {
    this.locked = false;
  }

  public async read(part: number): Promise<PageView> {
    this.refuseWhileLocked();
    const raw = await this.readUntilCaptchaGoes();

    if (raw.unverified) {
      return { status: 'secret_on_page', url: '', title: '', text: '', part, parts: 1, links: [] };
    }
    const status = PageStatusClassifier.classify({
      responseStatus: raw.responseStatus,
      title: raw.title,
      proxyErrorHeader: false,
      navigationFailed: raw.url.startsWith('chrome-error:'),
      captchaShown: raw.captchaShown,
    });
    const partSize = 20_000;
    const parts = Math.max(1, Math.ceil(raw.text.length / partSize));
    const start = (Math.max(part, 1) - 1) * partSize;
    const maxLinks = 500;
    return {
      ...status,
      url: raw.url,
      title: raw.title,
      text: raw.text.slice(start, start + partSize),
      part,
      parts,
      links: raw.links.slice(0, maxLinks),
    };
  }

  public async fingerprint(): Promise<string> {
    this.refuseWhileLocked();
    const state = await this.run(fingerprintState, this.fingerprintCode());
    const digest = state.unverified
      ? 'unverified'
      : createHash('sha256').update(state.text.replaceAll(' [active]', '')).digest('hex');
    return JSON.stringify([state.tabs, state.url, digest]);
  }

  public async look(): Promise<string> {
    this.refuseWhileLocked();
    const shot = await this.run(lookShot, this.lookCode());
    if (shot.unverified) {
      throw new SecretOnPageError();
    }
    return shot.png;
  }

  private async readUntilCaptchaGoes(): Promise<RawRead> {
    const waitMs = this.options.captchaWaitMs ?? 60_000;
    const pollMs = this.options.captchaPollMs ?? 2_000;
    const deadline = Date.now() + waitMs;

    let raw = await this.run(rawRead, this.readCode());
    while (!raw.unverified && raw.captchaShown && Date.now() < deadline) {
      await setTimeout(pollMs, undefined, { signal: this.session.signal });
      this.refuseWhileLocked();
      raw = await this.run(rawRead, this.readCode());
    }
    return raw;
  }

  private refuseWhileLocked(): void {
    if (this.locked) {
      throw new SecretOnPageError();
    }
  }

  private async run<T>(schema: z.ZodType<T>, code: string): Promise<T> {
    const result = await this.session.execute(code, { repeatable: true, signal: this.session.signal });
    if (!result.ok) {
      throw new PageReadError(result.code);
    }
    return RemoteValue.parse(schema, result.value);
  }

  private emptyAllFramesCode(): string {
    return `
      ${EMPTY_ALL_FRAMES}
      const remaining = await emptyAllFrames();
    `;
  }

  private lookCode(): string {
    return `
      ${this.emptyAllFramesCode()}
      if (remaining > 0) {
        return { unverified: true, png: '' };
      }
      const png = (await page.screenshot({ type: 'png' })).toString('base64');
      return { unverified: false, png };
    `;
  }

  private fingerprintCode(): string {
    return `
      ${this.emptyAllFramesCode()}
      const tabs = context.pages().length;
      if (remaining > 0) {
        return { unverified: true, tabs, url: '', text: '' };
      }
      const text = await page.ariaSnapshot({ mode: 'ai' });
      return { unverified: false, tabs, url: page.url(), text };
    `;
  }

  private readCode(): string {
    const captchaShown = `() => {
    const isShown = (element) => {
      const box = element.getBoundingClientRect();
      if (box.width < 10 || box.height < 10) {
        return false;
      }
      for (let node = element; node; node = node.parentElement) {
        const style = getComputedStyle(node);
        if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') {
          return false;
        }
      }
      return true;
    };
    const asksForAction = (src) => {
      if (/recaptcha\\/(api2|enterprise)\\/anchor/i.test(src)) {
        return !/[?&#]size=invisible/i.test(src);
      } else if (/recaptcha\\/(api2|enterprise)\\/bframe/i.test(src)) {
        return true;
      } else if (/hcaptcha\\.com/i.test(src)) {
        return /frame=(checkbox|challenge)/i.test(src) && !/size=invisible/i.test(src);
      } else {
        return /challenges\\.cloudflare\\.com/i.test(src);
      }
    };
    const widget = Array.from(document.querySelectorAll('iframe')).some((frame) => asksForAction(frame.src) && isShown(frame));
    const token = Array.from(
      document.querySelectorAll('[name="g-recaptcha-response"], [name="h-captcha-response"], [name="cf-turnstile-response"]'),
    ).some((field) => field.value !== '');
    return widget && !token;
  }`;
    return `
      const captcha = await page.evaluate(${captchaShown}).catch(() => false);

      ${this.emptyAllFramesCode()}
      if (remaining > 0) {
        return { unverified: true };
      }

      const text = await page.ariaSnapshot({ mode: 'ai' });
      const url = page.url();
      const title = await page.title().catch(() => '');
      const responseStatus = await page
        .evaluate(() => {
          const entry = performance.getEntriesByType('navigation')[0];
          return entry && entry.responseStatus ? entry.responseStatus : 0;
        })
        .catch(() => 0);
      const links = await page
        .evaluate(() => {
          const anchors = Array.from(document.querySelectorAll('a[href]'));
          const hrefs = new Set(anchors.map((anchor) => anchor.href));
          return Array.from(hrefs).filter((href) => /^https?:/i.test(href));
        })
        .catch(() => []);
      return { unverified: false, url, title, text, links, responseStatus, captchaShown: captcha };
    `;
  }
}
