import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Page } from 'playwright';
import type { BrowserSession } from '@/adapter/outbound/browser/browser-driver.js';
import { PageReader } from '@/adapter/outbound/browser/page-reader.js';
import { SecretOnPageError } from '@/application/port/outbound/secret-on-page-error.js';
import { openLocalSession } from '../../../__support__/local-browser.js';

const SECRET = 'S3cret-Pw-9137';

class Fixtures {
  private static page(title: string, body: string): string {
    return `<!doctype html><html><head><title>${title}</title></head><body>${body}</body></html>`;
  }

  private static fillScript(selector: string): string {
    return `<script>document.querySelector(${JSON.stringify(selector)}).value = ${JSON.stringify(SECRET)};</script>`;
  }

  public static route(path: string, port: number): { status: number; html: string } {
    switch (path) {
      case '/filled':
        return {
          status: 200,
          html: Fixtures.page(
            'login',
            `<label>비밀번호<input type="password" id="p"></label>${Fixtures.fillScript('#p')}`,
          ),
        };
      case '/framed':
        return {
          status: 200,
          html: Fixtures.page('framed', `<p>outer</p><iframe src="http://127.0.0.1:${port}/filled"></iframe>`),
        };
      case '/shown':
        return {
          status: 200,
          html: Fixtures.page('shown', `<input type="text" name="password" id="p">${Fixtures.fillScript('#p')}`),
        };
      case '/stuck':
        return {
          status: 200,
          html: Fixtures.page(
            'stuck',
            `<input type="password" id="p"><script>
              const field = document.getElementById('p');
              Object.defineProperty(field, 'value', { get: () => ${JSON.stringify(SECRET)}, set: () => {} });
            </script>`,
          ),
        };
      case '/placeholder-secret':
        return {
          status: 200,
          html: Fixtures.page(
            'ph',
            `<input type="text" id="p" placeholder="비밀번호 입력">${Fixtures.fillScript('#p')}`,
          ),
        };
      case '/none':
        return {
          status: 200,
          html: Fixtures.page(
            'plain',
            '<h1>hello</h1><a href="https://example.com/a">a</a><a href="mailto:x@y.z">m</a><a href="/rel">r</a>',
          ),
        };
      case '/long': {
        const longParagraphs = Array.from({ length: 1500 }, (_, i) => `<p>paragraph number ${i}</p>`).join('');
        return { status: 200, html: Fixtures.page('long', longParagraphs) };
      }
      case '/many-links':
        return {
          status: 200,
          html: Fixtures.page(
            'links',
            Array.from({ length: 700 }, (_, i) => `<a href="https://example.com/${i}">l${i}</a>`).join(''),
          ),
        };
      case '/denied':
        return { status: 403, html: Fixtures.page('Access Denied', 'no') };
      case '/limited':
        return { status: 429, html: Fixtures.page('slow down', 'no') };
      case '/proxy':
        return { status: 502, html: Fixtures.page('proxy error', 'error code provider_unreachable') };
      case '/captcha':
        return {
          status: 200,
          html: Fixtures.page(
            'captcha',
            '<iframe src="/recaptcha/api2/anchor?size=normal" width="300" height="80"></iframe>',
          ),
        };
      case '/captcha-solved':
        return {
          status: 200,
          html: Fixtures.page(
            'captcha',
            '<iframe src="/recaptcha/api2/anchor?size=normal" width="300" height="80"></iframe><textarea name="g-recaptcha-response">tok</textarea>',
          ),
        };
      case '/captcha-gone':
        return {
          status: 200,
          html: Fixtures.page(
            'captcha',
            '<iframe id="c" src="/recaptcha/api2/anchor?size=normal" width="300" height="80"></iframe><script>setTimeout(() => document.getElementById("c").remove(), 400)</script>',
          ),
        };
      case '/captcha-badge':
        return {
          status: 200,
          html: Fixtures.page(
            'badge',
            '<p>shop</p><div style="position:fixed;right:0;bottom:0"><iframe src="/recaptcha/api2/anchor?size=invisible" width="256" height="60"></iframe></div>',
          ),
        };
      case '/captcha-hidden-challenge':
        return {
          status: 200,
          html: Fixtures.page(
            'hidden challenge',
            '<p>shop</p><div style="visibility:hidden;opacity:0;position:absolute"><iframe src="/recaptcha/api2/bframe" width="400" height="580"></iframe></div>',
          ),
        };
      case '/captcha-shown-challenge':
        return {
          status: 200,
          html: Fixtures.page(
            'shown challenge',
            '<p>login form</p><div style="position:absolute;top:50px"><iframe src="/recaptcha/api2/bframe" width="400" height="580"></iframe></div>',
          ),
        };
      case '/captcha-hcaptcha':
        return {
          status: 200,
          html: Fixtures.page(
            'hcaptcha',
            '<iframe src="/hcaptcha.com/captcha?frame=checkbox" width="300" height="80"></iframe>',
          ),
        };
      case '/recaptcha/api2/bframe':
      case '/hcaptcha.com/captcha':
        return { status: 200, html: Fixtures.page('challenge', 'pick all the buses') };
      case '/recaptcha/api2/anchor':
        return { status: 200, html: Fixtures.page('anchor', 'i am not a robot') };
      default:
        return { status: 404, html: Fixtures.page('missing', 'missing') };
    }
  }
}

describe('PageReader', () => {
  let server: Server;
  let origin: string;
  beforeAll(async () => {
    server = createServer((request, response) => {
      const port = (server.address() as AddressInfo).port;
      const route = Fixtures.route((request.url ?? '/').split('?')[0] ?? '/', port);
      response.writeHead(route.status, { 'content-type': 'text/html; charset=utf-8' });
      response.end(route.html);
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    origin = `http://localhost:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    await new Promise((resolve) => server.close(resolve));
  });

  let page: Page;
  let reader: PageReader;
  let close: () => Promise<void>;
  let local: Awaited<ReturnType<typeof openLocalSession>>;

  beforeEach(async () => {
    local = await openLocalSession();
    page = local.page;
    close = local.close;
    reader = new PageReader(local.session, { captchaWaitMs: 1200, captchaPollMs: 200 });
  });

  afterEach(async () => {
    await close();
  });

  const countingSession = (): { session: BrowserSession; reads: () => number } => {
    let reads = 0;
    const session = Object.create(local.session, {
      execute: {
        value: (code: string, options?: { repeatable?: boolean; signal?: AbortSignal }) => {
          reads += 1;
          return local.session.execute(code, options);
        },
      },
    }) as BrowserSession;
    return { session, reads: () => reads };
  };

  it('[when]:a password is filled, [then]:the text never holds it and the field is empty', async () => {
    await page.goto(`${origin}/filled`);

    const view = await reader.read(1);

    expect(view.status).toBe('ok');
    expect(view.text).not.toContain(SECRET);
    expect(await page.inputValue('#p')).toBe('');
  });

  const fieldValues = (): Promise<string[]> =>
    Promise.all(
      page
        .frames()
        .map((frame) => frame.evaluate(() => document.querySelector<HTMLInputElement>('input')?.value ?? '')),
    );

  it('[when]:a password is inside a cross-origin iframe, [then]:it is emptied and absent from the text', async () => {
    await page.goto(`${origin}/framed`);

    const view = await reader.read(1);

    expect(view.text).toContain('outer');
    expect(view.text).not.toContain(SECRET);
    expect((await fieldValues()).every((value) => value === '')).toBe(true);
  });

  it('[when]:a show button turned the password into text, [then]:it is still emptied', async () => {
    await page.goto(`${origin}/shown`);

    const view = await reader.read(1);

    expect(view.text).not.toContain(SECRET);
    expect(await page.inputValue('#p')).toBe('');
  });

  it('[when]:the page has no password, [then]:the text and links come back', async () => {
    await page.goto(`${origin}/none`);

    const view = await reader.read(1);

    expect(view).toMatchObject({ status: 'ok', title: 'plain', part: 1, parts: 1 });
    expect(view.url).toBe(`${origin}/none`);
    expect(view.text).toContain('hello');
    expect(view.links).toEqual(['https://example.com/a', `${origin}/rel`]);
  });

  it('[when]:a field cannot be emptied, [then]:the view is secret_on_page with no text', async () => {
    await page.goto(`${origin}/stuck`);

    const view = await reader.read(1);

    expect(view).toMatchObject({ status: 'secret_on_page', text: '', links: [] });
    expect(JSON.stringify(view)).not.toContain(SECRET);
  });

  it('[when]:the gate is locked, [then]:read and look throw SECRET_ON_PAGE', async () => {
    await page.goto(`${origin}/none`);
    reader.lock();

    await expect(reader.read(1)).rejects.toBeInstanceOf(SecretOnPageError);
    await expect(reader.look()).rejects.toMatchObject({ code: 'SECRET_ON_PAGE' });
  });

  it('[when]:the gate is unlocked again, [then]:reads work again', async () => {
    await page.goto(`${origin}/none`);
    reader.lock();

    reader.unlock();

    expect((await reader.read(1)).status).toBe('ok');
  });

  it('[when]:look is called with a filled password, [then]:a png comes back and the field is empty', async () => {
    await page.goto(`${origin}/shown`);

    const image = await reader.look();

    expect(Buffer.from(image, 'base64').subarray(1, 4).toString()).toBe('PNG');
    expect(await page.inputValue('#p')).toBe('');
  });

  it('[when]:look meets a field that cannot be emptied, [then]:it throws SECRET_ON_PAGE', async () => {
    await page.goto(`${origin}/stuck`);

    await expect(reader.look()).rejects.toBeInstanceOf(SecretOnPageError);
  });

  it('[when]:the page is long, [then]:parts hold 20000 characters', async () => {
    await page.goto(`${origin}/long`);

    const first = await reader.read(1);
    const last = await reader.read(first.parts);

    expect(first.parts).toBeGreaterThan(1);
    expect(first.text).toHaveLength(20_000);
    expect(last.part).toBe(first.parts);
    expect(last.text.length).toBeGreaterThan(0);
    expect(last.text.length).toBeLessThanOrEqual(20_000);
  });

  it('[when]:a part past the end is read, [then]:it is empty', async () => {
    await page.goto(`${origin}/long`);
    const first = await reader.read(1);

    const past = await reader.read(first.parts + 1);

    expect(past).toMatchObject({ part: first.parts + 1, parts: first.parts, text: '' });
  });

  it('[when]:the page has many links, [then]:at most 500 come back', async () => {
    await page.goto(`${origin}/many-links`);

    expect((await reader.read(1)).links).toHaveLength(500);
  });

  it('[when]:the main response is 403, [then]:the status is blocked with access_denied', async () => {
    await page.goto(`${origin}/denied`);

    expect(await reader.read(1)).toMatchObject({ status: 'blocked', symptom: 'access_denied' });
  });

  it('[when]:the main response is 429, [then]:the status is blocked with rate_limited', async () => {
    await page.goto(`${origin}/limited`);

    expect(await reader.read(1)).toMatchObject({ status: 'blocked', symptom: 'rate_limited' });
  });

  it('[when]:the title is proxy error, [then]:the status is unreachable', async () => {
    await page.goto(`${origin}/proxy`);

    expect((await reader.read(1)).status).toBe('unreachable');
  });

  it('[when]:the navigation failed, [then]:the status is unreachable', async () => {
    await expect(page.goto('http://127.0.0.1:1/')).rejects.toThrow();

    expect((await reader.read(1)).status).toBe('unreachable');
  });

  it('[when]:a captcha frame has no token, [then]:the status is captcha', async () => {
    await page.goto(`${origin}/captcha`);

    expect(await reader.read(1)).toMatchObject({ status: 'captcha', symptom: 'captcha' });
  });

  it('[when]:only the invisible reCAPTCHA badge is shown, [then]:the status is ok', async () => {
    await page.goto(`${origin}/captcha-badge`);

    expect((await reader.read(1)).status).toBe('ok');
  });

  it('[when]:the reCAPTCHA challenge frame is hidden, [then]:the status is ok', async () => {
    await page.goto(`${origin}/captcha-hidden-challenge`);

    expect((await reader.read(1)).status).toBe('ok');
  });

  it('[when]:the reCAPTCHA challenge frame is shown, [then]:the status is captcha and the text stays', async () => {
    await page.goto(`${origin}/captcha-shown-challenge`);

    const view = await reader.read(1);

    expect(view).toMatchObject({ status: 'captcha', symptom: 'captcha' });
    expect(view.text).toContain('login form');
  });

  it('[when]:an hCaptcha checkbox has no token, [then]:the status is captcha', async () => {
    await page.goto(`${origin}/captcha-hcaptcha`);

    expect((await reader.read(1)).status).toBe('captcha');
  });

  it('[when]:a captcha stays, [then]:the page is read again every poll until the wait runs out', async () => {
    await page.goto(`${origin}/captcha`);
    const counting = countingSession();
    const polling = new PageReader(counting.session, { captchaWaitMs: 1200, captchaPollMs: 200 });

    const view = await polling.read(1);

    expect(view.status).toBe('captcha');
    expect(view.text).toContain('captcha');
    expect(counting.reads()).toBeGreaterThanOrEqual(3);
  });

  it('[when]:the run is cancelled during the captcha wait, [then]:the reader stops polling', async () => {
    await page.goto(`${origin}/captcha`);
    const cancel = new AbortController();
    const session = Object.assign(Object.create(Object.getPrototypeOf(local.session)), local.session, {
      signal: cancel.signal,
    }) as BrowserSession;
    const waiting = new PageReader(session, { captchaWaitMs: 60_000, captchaPollMs: 200 });

    const reading = waiting.read(1).catch((error: unknown) => error);
    setTimeout(() => cancel.abort(), 300);
    const started = Date.now();

    expect(await reading).toMatchObject({ name: 'AbortError' });
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it('[when]:the remote browser returns something that is not a page read, [then]:the read fails as page_error', async () => {
    const garbled = { ...local.session, sessionId: 'garbled', execute: () => Promise.resolve({ ok: true, value: 42 }) };
    const garbledReader = new PageReader(garbled as unknown as BrowserSession);

    await expect(garbledReader.read(1)).rejects.toMatchObject({ name: 'Error', code: 'page_error' });
    await expect(garbledReader.fingerprint()).rejects.toMatchObject({ code: 'page_error' });
    await expect(garbledReader.look()).rejects.toMatchObject({ code: 'page_error' });
  });

  it('[when]:a captcha frame has a token, [then]:the status is ok', async () => {
    await page.goto(`${origin}/captcha-solved`);

    expect((await reader.read(1)).status).toBe('ok');
  });

  it('[when]:a captcha disappears within the wait, [then]:the status is ok', async () => {
    await page.goto(`${origin}/captcha-gone`);

    expect((await reader.read(1)).status).toBe('ok');
  });

  describe('fingerprint', () => {
    it('[when]:only the last part of a long page changes, [then]:the fingerprint differs', async () => {
      await page.goto(`${origin}/long`);
      const before = await reader.fingerprint();

      await page.evaluate(() => {
        document.querySelector('p:last-of-type')!.textContent = 'tail changed';
      });

      expect(await reader.fingerprint()).not.toBe(before);
    });

    it('[when]:nothing changes, [then]:the fingerprint is the same', async () => {
      await page.goto(`${origin}/none`);

      expect(await reader.fingerprint()).toBe(await reader.fingerprint());
    });

    it('[when]:a tab opens, [then]:the fingerprint differs', async () => {
      await page.goto(`${origin}/none`);
      const before = await reader.fingerprint();

      await page.context().newPage();

      expect(await reader.fingerprint()).not.toBe(before);
    });

    it('[when]:a fingerprint is taken, [then]:it holds no text of the page', async () => {
      await page.goto(`${origin}/none`);

      expect(await reader.fingerprint()).not.toContain('hello');
    });

    it('[when]:the page shows a captcha, [then]:it returns without the captcha wait', async () => {
      await page.goto(`${origin}/captcha`);
      const counting = countingSession();
      const polling = new PageReader(counting.session, { captchaWaitMs: 1200, captchaPollMs: 200 });

      await polling.fingerprint();

      expect(counting.reads()).toBe(1);
    });

    it('[when]:the gate is locked, [then]:it refuses like a read', async () => {
      await page.goto(`${origin}/none`);
      reader.lock();

      await expect(reader.fingerprint()).rejects.toBeInstanceOf(SecretOnPageError);
    });

    it('[when]:a password is filled, [then]:the field is emptied first', async () => {
      await page.goto(`${origin}/filled`);

      await reader.fingerprint();

      expect(await page.inputValue('#p')).toBe('');
    });
  });

  it('[when]:a text field is named only by a password placeholder, [then]:it is emptied', async () => {
    await page.goto(`${origin}/placeholder-secret`);

    const view = await reader.read(1);

    expect(view.text).not.toContain(SECRET);
    expect(await page.inputValue('#p')).toBe('');
  });
});
