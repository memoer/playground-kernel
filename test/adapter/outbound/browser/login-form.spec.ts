import { Logger } from '@nestjs/common';
import type { Page } from 'playwright';
import type { ActiveBrowser, ActiveBrowsers, BrowserSession } from '@/adapter/outbound/browser/browser-driver.js';
import { LoginFormFiller } from '@/adapter/outbound/browser/login-form.js';
import { PageReader } from '@/adapter/outbound/browser/page-reader.js';
import type { LoginFormResult } from '@/application/port/outbound/login-form.port.js';
import type { LoginVault, VaultFillTarget } from '@/application/port/outbound/login-vault.port.js';
import type { RunContext } from '@/application/service/run/run-context.js';
import { openLocalSession } from '../../../__support__/local-browser.js';

const SECRET = `p"a'ss\\w 비밀 번호&=%+9`;

class Site {
  private static form(extra: {
    action?: string;
    method?: string;
    submit?: string;
    body?: string;
    scripts?: string;
  }): string {
    const submit = extra.submit ?? '<button type="submit" id="go">로그인</button>';
    return `<!doctype html><html><head><title>login</title></head><body>${extra.body ?? ''}
      <form method="${extra.method ?? 'post'}" action="${extra.action ?? '/session'}" id="f">
        <input type="text" id="u" name="id" aria-label="아이디">
        <input type="password" id="p" name="pw" aria-label="비밀번호">
        ${submit}
      </form>${extra.scripts ?? ''}</body></html>`;
  }

  private static escape(text: string): string {
    return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('"', '&quot;');
  }

  public static pageFor(path: string, post: string | null): string {
    const sent = new URLSearchParams(post ?? '').get('pw');
    switch (path) {
      case '/login':
        return Site.form({});
      case '/session':
        return sent === SECRET ? '<h1>환영합니다</h1>' : Site.form({ body: '<p>틀렸어요</p>' });
      case '/echo-url':
        return Site.form({ method: 'get', action: '/landed' });
      case '/landed':
        return '<h1>landed</h1>';
      case '/echo-text':
        return Site.form({ action: '/shown' });
      case '/shown':
        return `<h1>입력값</h1><p>${Site.escape(sent ?? '')}</p>`;
      case '/printed':
        return Site.form({
          body: '<div id="mirror"></div>',
          scripts:
            '<script>document.getElementById("p").addEventListener("input", (e) => { document.getElementById("mirror").textContent = e.target.value; });</script>',
        });
      case '/enter-only':
        return Site.form({
          submit: '',
          scripts:
            '<script>document.getElementById("p").addEventListener("keydown", (e) => { if (e.key === "Enter") document.getElementById("f").submit(); });</script>',
        });
      case '/text-field':
        return Site.form({}).replace('type="password"', 'type="text"');
      case '/framed':
        return '<!doctype html><body><iframe src="https://other.example.net/inner" width="400" height="200"></iframe></body>';
      case '/stuck':
        return Site.form({
          submit: '<button type="button" id="go">로그인</button>',
          scripts: `<script>Object.defineProperty(document.getElementById('p'), 'value', { get: () => ${JSON.stringify(SECRET)}, set: () => {} });</script>`,
        });
      case '/changes-type':
        return Site.form({
          scripts:
            '<script>document.getElementById("go").addEventListener("click", () => { document.getElementById("p").type = "text"; });</script>',
        });
      default:
        return '<h1>elsewhere</h1>';
    }
  }
}

class FakeVault implements LoginVault {
  public fills = 0;
  public lockedDuringFill = false;
  public beforeFill: (() => Promise<void>) | null = null;
  public outcome: 'completed' | 'failed' | 'unknown' = 'completed';
  public throwOnFill = false;
  public typed = SECRET;

  public constructor(
    private readonly page: Page,
    private readonly reader: PageReader,
  ) {}

  public async fill(
    _userId: string,
    _host: string,
    target: VaultFillTarget,
  ): Promise<'completed' | 'failed' | 'unknown'> {
    this.fills += 1;
    this.lockedDuringFill = await this.reader.fingerprint().then(
      () => false,
      () => true,
    );
    await this.beforeFill?.();
    if (this.throwOnFill) {
      throw new Error(`vault broke while typing ${SECRET}`);
    } else if (this.page.url() !== target.pageUrl) {
      return 'failed';
    } else {
      await this.typeIntoFrames(target);
      return this.outcome;
    }
  }

  private async typeIntoFrames(target: VaultFillTarget): Promise<void> {
    for (const frame of this.page.frames()) {
      for (const [selector, value] of [
        [target.usernameSelector, 'user-1'],
        [target.passwordSelector, this.typed],
      ] as const) {
        const field = selector ? frame.locator(selector).first() : null;
        if (field && (await field.count()) > 0) {
          await field.evaluate((element: HTMLInputElement, text: string) => {
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(element, text);
            element.dispatchEvent(new Event('input', { bubbles: true }));
          }, value);
        }
      }
    }
  }

  public openItem(): never {
    throw new Error('unused');
  }
  public reopenForm(): never {
    throw new Error('unused');
  }
  public waitUntilReady(): never {
    throw new Error('unused');
  }
  public deleteItem(): never {
    throw new Error('unused');
  }
  public listItemHosts(): never {
    throw new Error('unused');
  }
  public deleteVault(): never {
    throw new Error('unused');
  }
}

describe('LoginFormFiller', () => {
  let page: Page;
  let session: BrowserSession;
  let close: () => Promise<void>;
  let reader: PageReader;
  let vault: FakeVault;
  let filler: LoginFormFiller;
  let deleted: number;
  let logged: string[];

  const run = { runId: 'run-1', userId: 'user-1' } as RunContext;

  beforeEach(async () => {
    const local = await openLocalSession();
    page = local.page;
    close = local.close;
    session = local.session;
    deleted = 0;
    logged = [];
    const record = (...args: unknown[]) => {
      logged.push(args.map(String).join(' '));
    };
    vi.spyOn(Logger.prototype, 'log').mockImplementation(record);
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(record);
    vi.spyOn(Logger.prototype, 'error').mockImplementation(record);
    vi.spyOn(Logger.prototype, 'debug').mockImplementation(record);
    vi.spyOn(Logger.prototype, 'verbose').mockImplementation(record);
    await page.route('https://**/*', async (route) => {
      const url = new URL(route.request().url());
      const posted = route.request().postData();
      if (url.hostname === 'other.example.net') {
        await route.fulfill({
          contentType: 'text/html; charset=utf-8',
          body: '<input type="password" id="p" aria-label="비밀번호"><input type="text" id="u" aria-label="아이디">',
        });
        return;
      }
      await route.fulfill({
        contentType: 'text/html; charset=utf-8',
        body: Site.pageFor(url.pathname, posted),
      });
    });
    reader = new PageReader(session);
    vault = new FakeVault(page, reader);
    const active: ActiveBrowser = {
      session,
      gate: reader,
      delete: async () => {
        deleted += 1;
        await close();
      },
    };
    const browsers: ActiveBrowsers = { activeFor: (runId) => (runId === 'run-1' ? active : null) };
    filler = new LoginFormFiller(browsers, vault, { submitWaitMs: 1_500 });
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await close();
  });

  const refOf = async (role: string, name: string): Promise<string> => {
    const snapshot = await page.ariaSnapshot({ mode: 'ai' });
    const line = snapshot.split('\n').find((row) => row.includes(`${role} "${name}"`));
    const ref = line?.match(/\[ref=(\w+)\]/)?.[1];
    if (!ref) {
      throw new Error(`no ${role} "${name}" in:\n${snapshot}`);
    }
    return ref;
  };

  const open = async (path: string): Promise<void> => {
    await page.goto(`https://login.example.com${path}`);
  };

  const submit = async (
    overrides: { submitRef?: string | null; passwordName?: string; loginHost?: string } = {},
  ): Promise<LoginFormResult> => {
    const submitRef = overrides.submitRef === undefined ? await refOf('button', '로그인') : overrides.submitRef;
    return filler.fillAndSubmit(run, {
      loginHost: overrides.loginHost ?? 'login.example.com',
      usernameRef: await refOf('textbox', '아이디'),
      passwordRef: await refOf('textbox', overrides.passwordName ?? '비밀번호'),
      submitRef,
    });
  };

  const leftover = async (): Promise<string> => {
    const perFrame = await Promise.all(
      page.frames().map(async (frame) => {
        const html = await frame.evaluate(() => document.documentElement.innerHTML + document.body?.innerText);
        const values = await frame.evaluate(() =>
          Array.from(document.querySelectorAll('input, textarea')).map((field) => (field as HTMLInputElement).value),
        );
        return [html, ...values];
      }),
    );
    return [page.url(), ...perFrame.flat()].join('\n');
  };

  const expectNothingKept = async (result: LoginFormResult): Promise<void> => {
    expect(await leftover()).not.toContain(SECRET);
    expect(result).not.toContain('S3');
    expect(logged.join('\n')).not.toContain(SECRET);
  };

  it('[when]:the password is right, [then]:the form is gone, nothing is left and the gate is open', async () => {
    await open('/login');

    const result = await submit();

    expect(result).toBe('form_gone');
    await expectNothingKept(result);
    await expect(reader.fingerprint()).resolves.toBeTypeOf('string');
    expect(deleted).toBe(0);
  });

  it('[when]:the vault fills the password, [then]:the gate is locked while it types', async () => {
    await open('/login');

    await submit();

    expect(vault.lockedDuringFill).toBe(true);
  });

  it('[when]:the password is wrong, [then]:the form is still shown, empty, and the gate is open', async () => {
    await open('/login');
    vault.typed = `${SECRET}-typo`;

    const result = await submit();

    expect(result).toBe('form_still_shown');
    await expectNothingKept(result);
    await expect(reader.fingerprint()).resolves.toBeTypeOf('string');
  });

  it('[when]:the field is in a frame of another host, [then]:wrong_host before the vault is asked', async () => {
    await open('/framed');

    const result = await submit({ submitRef: null });

    expect(result).toBe('wrong_host');
    expect(vault.fills).toBe(0);
    await expect(reader.fingerprint()).resolves.toBeTypeOf('string');
  });

  it('[when]:the login host is not the page host, [then]:wrong_host before the vault is asked', async () => {
    await open('/login');

    const result = await submit({ loginHost: 'evil.example.org' });

    expect(result).toBe('wrong_host');
    expect(vault.fills).toBe(0);
  });

  it('[when]:the page is on an IP address, [then]:wrong_host before the vault is asked', async () => {
    await page.goto('https://127.0.0.1/login');

    const result = await submit({ loginHost: '127.0.0.1' });

    expect(result).toBe('wrong_host');
    expect(vault.fills).toBe(0);
  });

  it('[when]:a text field is offered as the password, [then]:password_field_not_found before the vault is asked', async () => {
    await open('/text-field');

    const result = await filler.fillAndSubmit(run, {
      loginHost: 'login.example.com',
      usernameRef: null,
      passwordRef: await refOf('textbox', '비밀번호'),
      submitRef: await refOf('button', '로그인'),
    });

    expect(result).toBe('password_field_not_found');
    expect(vault.fills).toBe(0);
  });

  it('[when]:the page moves between the check and the fill, [then]:unknown and nothing is left', async () => {
    await open('/login');
    vault.beforeFill = async () => {
      await page.goto('https://login.example.com/elsewhere');
    };

    const result = await submit();

    expect(result).toBe('unknown');
    await expectNothingKept(result);
    await expect(reader.fingerprint()).resolves.toBeTypeOf('string');
  });

  it('[when]:the vault reports a failed fill, [then]:unknown with the fields emptied and the gate open', async () => {
    await open('/login');
    vault.outcome = 'failed';

    const result = await submit();

    expect(result).toBe('unknown');
    await expectNothingKept(result);
    await expect(reader.fingerprint()).resolves.toBeTypeOf('string');
  });

  it('[when]:the vault reports an unknown fill, [then]:unknown with the fields emptied and the gate open', async () => {
    await open('/login');
    vault.outcome = 'unknown';

    const result = await submit();

    expect(result).toBe('unknown');
    await expectNothingKept(result);
  });

  it('[when]:the vault throws while typing, [then]:unknown and nothing is left', async () => {
    await open('/login');
    vault.throwOnFill = true;

    const result = await submit();

    expect(result).toBe('unknown');
    await expectNothingKept(result);
  });

  it('[when]:the password is echoed in the URL, [then]:secret_echoed and the page is blank', async () => {
    await open('/echo-url');

    const result = await submit();

    expect(result).toBe('secret_echoed');
    expect(page.url()).toBe('about:blank');
    await expectNothingKept(result);
    await expect(reader.fingerprint()).resolves.toBeTypeOf('string');
  });

  it('[when]:the password is echoed in the text, [then]:secret_echoed and the page is blank', async () => {
    await open('/echo-text');

    const result = await submit();

    expect(result).toBe('secret_echoed');
    expect(page.url()).toBe('about:blank');
    await expectNothingKept(result);
  });

  it('[when]:the practice page printed the password before the submit, [then]:the echo check is skipped and nothing is left', async () => {
    await open('/printed');

    const result = await submit();

    expect(result).toBe('form_gone');
    await expectNothingKept(result);
  });

  it('[when]:the login has no submit button, [then]:Enter submits it', async () => {
    await open('/enter-only');

    const result = await submit({ submitRef: null });

    expect(result).toBe('form_gone');
    await expectNothingKept(result);
  });

  it('[when]:the field cannot be emptied, [then]:the browser is deleted', async () => {
    await open('/stuck');

    const result = await submit();

    expect(result).toBe('form_still_shown');
    expect(deleted).toBe(1);
  });

  it('[when]:the page turns the field into text on submit, [then]:nothing is left on the page', async () => {
    await open('/changes-type');

    const result = await submit();

    expect(['form_gone', 'form_still_shown']).toContain(result);
    expect(await leftover()).not.toContain(SECRET);
  });

  it('[when]:the remote browser answers the form check with something else, [then]:unknown without asking the vault', async () => {
    await open('/login');
    const garbled = { ...session, execute: () => Promise.resolve({ ok: true, value: 'nonsense' }) } as BrowserSession;
    const active: ActiveBrowser = { session: garbled, gate: reader, delete: () => Promise.resolve() };
    const odd = new LoginFormFiller({ activeFor: () => active }, vault);

    const result = await odd.fillAndSubmit(run, {
      loginHost: 'login.example.com',
      usernameRef: null,
      passwordRef: await refOf('textbox', '비밀번호'),
      submitRef: null,
    });

    expect(result).toBe('unknown');
    expect(vault.fills).toBe(0);
  });

  it('[when]:the vault throws while typing, [then]:the warning names the error without the secret', async () => {
    await open('/login');
    vault.throwOnFill = true;

    await submit();

    expect(logged.some((line) => line.includes('run-1') && line.includes('fill'))).toBe(true);
    expect(logged.join('\n')).not.toContain(SECRET);
  });

  it('[when]:no browser is active for the run, [then]:unknown without asking the vault', async () => {
    await open('/login');

    const result = await filler.fillAndSubmit(
      { ...run, runId: 'other' },
      {
        loginHost: 'login.example.com',
        usernameRef: null,
        passwordRef: await refOf('textbox', '비밀번호'),
        submitRef: null,
      },
    );

    expect(result).toBe('unknown');
    expect(vault.fills).toBe(0);
  });
});
