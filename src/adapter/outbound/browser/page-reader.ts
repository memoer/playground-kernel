import { createHash } from 'node:crypto';
import { setTimeout } from 'node:timers/promises';
import type { PageView } from '@/application/port/outbound/browser-page.port.js';
import type { BrowserSession, CodeResult, SecretGate } from './browser-driver.js';
import { GuardedFields } from './guarded-fields.js';
import { PageStatusClassifier } from './page-status.js';

export class SecretOnPageError extends Error {
  public readonly code = 'SECRET_ON_PAGE';

  public constructor() {
    super('SECRET_ON_PAGE');
  }
}

export class PageReadError extends Error {
  public constructor(public readonly code: Extract<CodeResult, { ok: false }>['code']) {
    super(code);
  }
}

interface RawRead {
  unverified: boolean;
  url: string;
  title: string;
  text: string;
  links: string[];
  responseStatus: number;
  captchaShown: boolean;
}

export class PageReader implements SecretGate {
  private static readonly PART_SIZE = 20_000;
  private static readonly MAX_LINKS = 500;

  private static readonly EMPTY_GUARDED_FIELDS = `() => {
    const fieldsIn = (root, found) => {
      for (const field of root.querySelectorAll('input, textarea')) {
        found.push(field);
      }
      for (const element of root.querySelectorAll('*')) {
        if (element.shadowRoot) {
          fieldsIn(element.shadowRoot, found);
        }
      }
      return found;
    };
    const isGuarded = ${GuardedFields.IS_GUARDED};
    const guarded = fieldsIn(document, []).filter(isGuarded);
    for (const field of guarded) {
      const prototype = field instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(prototype, 'value').set.call(field, '');
      if (field.hasAttribute('value')) {
        field.setAttribute('value', '');
      }
    }
    return guarded.filter((field) => field.value !== '' || field.getAttribute('value')).length;
  }`;

  private static readonly CAPTCHA_SHOWN = `() => {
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
      }
      if (/recaptcha\\/(api2|enterprise)\\/bframe/i.test(src)) {
        return true;
      }
      if (/hcaptcha\\.com/i.test(src)) {
        return /frame=(checkbox|challenge)/i.test(src) && !/size=invisible/i.test(src);
      }
      return /challenges\\.cloudflare\\.com/i.test(src);
    };
    const widget = Array.from(document.querySelectorAll('iframe')).some((frame) => asksForAction(frame.src) && isShown(frame));
    const token = Array.from(
      document.querySelectorAll('[name="g-recaptcha-response"], [name="h-captcha-response"], [name="cf-turnstile-response"]'),
    ).some((field) => field.value !== '');
    return widget && !token;
  }`;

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
    const parts = Math.max(1, Math.ceil(raw.text.length / PageReader.PART_SIZE));
    const start = (Math.max(part, 1) - 1) * PageReader.PART_SIZE;
    return {
      ...status,
      url: raw.url,
      title: raw.title,
      text: raw.text.slice(start, start + PageReader.PART_SIZE),
      part,
      parts,
      links: raw.links.slice(0, PageReader.MAX_LINKS),
    };
  }

  public async fingerprint(): Promise<string> {
    this.refuseWhileLocked();
    const state = await this.run<{ unverified: boolean; tabs: number; url: string; text: string }>(
      this.fingerprintCode(),
    );
    const digest = state.unverified
      ? 'unverified'
      : createHash('sha256').update(state.text.replaceAll(' [active]', '')).digest('hex');
    return JSON.stringify([state.tabs, state.url, digest]);
  }

  public async look(): Promise<string> {
    this.refuseWhileLocked();
    const shot = await this.run<{ unverified: boolean; png: string }>(this.lookCode());
    if (shot.unverified) {
      throw new SecretOnPageError();
    }
    return shot.png;
  }

  private async readUntilCaptchaGoes(): Promise<RawRead> {
    const waitMs = this.options.captchaWaitMs ?? 60_000;
    const pollMs = this.options.captchaPollMs ?? 2_000;
    const deadline = Date.now() + waitMs;

    let raw = await this.run<RawRead>(this.readCode());
    while (raw.captchaShown && Date.now() < deadline) {
      await setTimeout(pollMs);
      this.refuseWhileLocked();
      raw = await this.run<RawRead>(this.readCode());
    }
    return raw;
  }

  private refuseWhileLocked(): void {
    if (this.locked) {
      throw new SecretOnPageError();
    }
  }

  private async run<T>(code: string): Promise<T> {
    const result = await this.session.execute(code, { repeatable: true });
    if (!result.ok) {
      throw new PageReadError(result.code);
    }
    return result.value as T;
  }

  private emptyAllFramesCode(): string {
    return `
      let remaining = 0;
      for (const frame of page.frames()) {
        if (frame.isDetached()) {
          continue;
        }
        try {
          remaining += await frame.evaluate(${PageReader.EMPTY_GUARDED_FIELDS});
        } catch {
          remaining += 1;
        }
      }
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
    return `
      const captcha = await page.evaluate(${PageReader.CAPTCHA_SHOWN}).catch(() => false);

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
        .evaluate(() =>
          Array.from(new Set(Array.from(document.querySelectorAll('a[href]')).map((anchor) => anchor.href))).filter((href) =>
            /^https?:/i.test(href),
          ),
        )
        .catch(() => []);
      return { unverified: false, url, title, text, links, responseStatus, captchaShown: captcha };
    `;
  }
}
