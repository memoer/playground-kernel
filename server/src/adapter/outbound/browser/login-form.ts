import { randomUUID } from 'node:crypto';
import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { z } from 'zod';
import type { LoginForm, LoginFormResult, LoginFormTarget } from '@/application/port/outbound/login-form.port.js';
import { LOGIN_VAULT, type VaultFiller } from '@/application/port/outbound/login-vault.port.js';
import type { RunContext } from '@/application/service/run/run-context.js';
import { LoginHost } from '@/domain/vo/login-host.js';
import { ACTIVE_BROWSERS, type ActiveBrowser, type ActiveBrowsers, type BrowserSession } from './browser-driver.js';
import { EMPTY_ALL_FRAMES } from './guarded-fields.js';
import { RemoteValue } from './remote-value.js';

const preparedSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.enum(['password_field_not_found', 'wrong_host']) }),
  z.object({ kind: z.literal('ready'), url: z.string(), frameUrl: z.string(), hasUsername: z.boolean() }),
]);
type Prepared = z.infer<typeof preparedSchema>;

const submittedSchema = z.object({
  outcome: z.enum(['form_gone', 'form_still_shown', 'secret_echoed', 'unknown']),
  empty: z.boolean(),
});

@Injectable()
export class LoginFormFiller implements LoginForm {
  private static readonly HOST_OF = String.raw`(url) => {
    try {
      const parsed = new URL(url);
      if (parsed.protocol !== 'https:' || parsed.port !== '' || parsed.username !== '' || parsed.password !== '') {
        return null;
      }
      const host = parsed.hostname.toLowerCase();
      return host.startsWith('www.') ? host.slice(4) : host;
    } catch {
      return null;
    }
  }`;

  private readonly logger = new Logger(LoginFormFiller.name);

  public constructor(
    @Inject(ACTIVE_BROWSERS) private readonly browsers: ActiveBrowsers,
    @Inject(LOGIN_VAULT) private readonly vault: VaultFiller,
    @Optional() private readonly options: { submitWaitMs?: number } = {},
  ) {}

  public async fillAndSubmit(run: RunContext, target: LoginFormTarget): Promise<LoginFormResult> {
    const active = this.browsers.activeFor(run.runId);
    if (!active) {
      return 'unknown';
    }
    const nonce = randomUUID();
    const checked = await active.session.execute(LoginFormFiller.prepareCode(target, nonce));
    if (!checked.ok) {
      return 'unknown';
    }
    const parsed = preparedSchema.safeParse(checked.value);
    if (!parsed.success) {
      this.logger.warn(`Run ${run.runId}: the form check returned an unexpected value: ${parsed.error.message}`);
      return 'unknown';
    }
    const prepared = parsed.data;
    if (prepared.kind !== 'ready') {
      return prepared.kind;
    } else if (
      LoginHost.fromUrl(prepared.url) !== target.loginHost ||
      LoginHost.fromUrl(prepared.frameUrl) !== target.loginHost
    ) {
      return 'wrong_host';
    }

    active.gate.lock();
    try {
      return await this.fillLocked(active, run, target, nonce, prepared);
    } catch (error) {
      this.logger.warn(`Run ${run.runId}: the login form step failed: ${LoginFormFiller.describe(error)}`);
      await this.settle(active);
      return 'unknown';
    }
  }

  private async fillLocked(
    active: ActiveBrowser,
    run: RunContext,
    target: LoginFormTarget,
    nonce: string,
    prepared: Extract<Prepared, { kind: 'ready' }>,
  ): Promise<LoginFormResult> {
    const filled = await this.vault
      .fill(run.userId, target.loginHost, {
        sessionId: active.session.sessionId,
        pageUrl: prepared.url,
        usernameSelector: prepared.hasUsername ? LoginFormFiller.marked(nonce, 'username') : null,
        passwordSelector: LoginFormFiller.marked(nonce, 'password'),
      })
      .catch((error: unknown) => {
        this.logger.warn(`Run ${run.runId}: the vault could not fill the login: ${LoginFormFiller.describe(error)}`);
        return 'unknown' as const;
      });
    if (filled !== 'completed') {
      await this.settle(active);
      return 'unknown';
    }

    const submitted = await active.session.execute(this.submitCode(target, nonce));
    if (!submitted.ok) {
      await this.settle(active);
      return 'unknown';
    }
    const result = RemoteValue.parse(submittedSchema, submitted.value);
    if (!result.empty) {
      await this.discard(active);
      return result.outcome;
    }
    if (result.outcome === 'secret_echoed') {
      const blanked = await active.session.execute(`await page.goto('about:blank'); return true;`);
      if (!blanked.ok) {
        await this.discard(active);
        return result.outcome;
      }
    }
    active.gate.unlock();
    return result.outcome;
  }

  private async settle(active: ActiveBrowser): Promise<void> {
    const verified = await this.emptyAndVerify(active.session);
    if (verified) {
      active.gate.unlock();
      return;
    }
    await this.discard(active);
  }

  private async emptyAndVerify(session: BrowserSession): Promise<boolean> {
    const result = await session
      .execute(`${EMPTY_ALL_FRAMES} return (await emptyAllFrames()) === 0;`)
      .catch((error: unknown) => {
        this.logger.warn(`Emptying the login page failed: ${LoginFormFiller.describe(error)}`);
        return null;
      });
    return result?.ok === true && result.value === true;
  }

  private async discard(active: ActiveBrowser): Promise<void> {
    this.logger.warn('Deleting the browser: the login page could not be verified empty');
    try {
      await active.delete();
    } catch (error) {
      this.logger.warn(`Deleting the browser after a login failed: ${LoginFormFiller.describe(error)}`);
    }
  }

  private static describe(error: unknown): string {
    return error instanceof Error ? error.name : `non-error thrown (${typeof error})`;
  }

  private static marked(nonce: string, field: 'username' | 'password'): string {
    return `[data-agent-secret="${nonce}-${field}"]`;
  }

  private static prepareCode(target: LoginFormTarget, nonce: string): string {
    return `
      const hostOf = ${LoginFormFiller.HOST_OF};
      const wanted = ${JSON.stringify(target.loginHost)};
      const pick = async (ref) => page.locator(${'`aria-ref=${ref}`'}).first().elementHandle({ timeout: 3000 }).catch(() => null);
      const password = await pick(${JSON.stringify(target.passwordRef)});
      if (!password || !(await password.evaluate((el) => el instanceof HTMLInputElement && el.type === 'password'))) {
        return { kind: 'password_field_not_found' };
      }
      const frame = await password.ownerFrame();
      const url = page.url();
      if (!frame || hostOf(url) !== wanted || hostOf(frame.url()) !== wanted) {
        return { kind: 'wrong_host' };
      }
      const username = ${target.usernameRef === null ? 'null' : `await pick(${JSON.stringify(target.usernameRef)})`};
      const usernameFrame = username ? await username.ownerFrame() : null;
      if (usernameFrame && hostOf(usernameFrame.url()) !== wanted) {
        return { kind: 'wrong_host' };
      }
      await password.evaluate((el, value) => el.setAttribute('data-agent-secret', value), ${JSON.stringify(`${nonce}-password`)});
      if (username) {
        await username.evaluate((el, value) => el.setAttribute('data-agent-secret', value), ${JSON.stringify(`${nonce}-username`)});
      }
      return { kind: 'ready', url, frameUrl: frame.url(), hasUsername: Boolean(username) };
    `;
  }

  private submitCode(target: LoginFormTarget, nonce: string): string {
    const waitMs = this.options.submitWaitMs ?? 10_000;
    const marker = LoginFormFiller.marked(nonce, 'password');
    return `
      const hostOf = ${LoginFormFiller.HOST_OF};
      const wanted = ${JSON.stringify(target.loginHost)};
      const marker = ${JSON.stringify(marker)};
      ${EMPTY_ALL_FRAMES}
      const markedField = async () => {
        for (const frame of page.frames()) {
          if (!frame.isDetached() && (await frame.locator(marker).count().catch(() => 0)) > 0) {
            return { frame, field: frame.locator(marker).first() };
          }
        }
        return null;
      };
      const passwordShown = async () => {
        for (const frame of page.frames()) {
          if (!frame.isDetached() && (await frame.locator('input[type=password]').count().catch(() => 0)) > 0) {
            return true;
          }
        }
        return false;
      };
      const texts = async () => {
        const found = [];
        for (const frame of page.frames()) {
          found.push(await frame.evaluate(() => (document.body ? document.body.innerText : '')).catch(() => ''));
        }
        return found;
      };
      const stop = async (outcome) => ({ outcome, empty: (await emptyAllFrames()) === 0 });

      const found = await markedField();
      if (!found) {
        return stop('unknown');
      }
      const secret = await found.field.inputValue({ timeout: 2000 }).catch(() => '');
      if (secret === '' || hostOf(page.url()) !== wanted || hostOf(found.frame.url()) !== wanted) {
        return stop('unknown');
      }
      const printedBefore = (await texts()).some((text) => text.includes(secret));
      const urlBefore = page.url();

      try {
        ${target.submitRef === null ? `await found.field.press('Enter', { timeout: 5000 });` : `await page.locator(${JSON.stringify(`aria-ref=${target.submitRef}`)}).first().click({ timeout: 5000 });`}
      } catch {
        return stop('unknown');
      }

      const deadline = Date.now() + ${waitMs};
      while (Date.now() < deadline) {
        await page.waitForTimeout(150);
        if (page.url() !== urlBefore) {
          await page.waitForLoadState('domcontentloaded', { timeout: 3000 }).catch(() => undefined);
          break;
        } else if (!(await passwordShown())) {
          break;
        }
      }

      const shown = await passwordShown();
      const decoded = (text) => {
        try {
          return decodeURIComponent(text.replaceAll('+', ' '));
        } catch {
          return text;
        }
      };
      const inUrl = context.pages().some((tab) => {
        const address = tab.url();
        return address.includes(secret) || address.includes(encodeURIComponent(secret)) || decoded(address).includes(secret);
      });
      const inText = !printedBefore && (await texts()).some((text) => text.includes(secret));
      const outcome = inUrl || inText ? 'secret_echoed' : shown ? 'form_still_shown' : 'form_gone';
      return stop(outcome);
    `;
  }
}
