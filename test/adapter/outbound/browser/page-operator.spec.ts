import { createServer, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Page } from 'playwright';
import type { BrowserSession, CodeResult } from '@/adapter/outbound/browser/browser-driver.js';
import { PageOperator } from '@/adapter/outbound/browser/page-operator.js';
import { PageReader } from '@/adapter/outbound/browser/page-reader.js';
import { SecretOnPageError } from '@/application/port/outbound/browser-page.port.js';
import { openLocalSession } from '../../../__support__/local-browser.js';

class Fixtures {
  public static page(title: string, body: string): string {
    return `<!doctype html><html><head><title>${title}</title></head><body>${body}</body></html>`;
  }

  public static html(path: string): string | null {
    switch (path) {
      case '/changes':
        return Fixtures.page('changes', `<button onclick="document.body.append('다녀옴')">추가</button>`);
      case '/nothing':
        return Fixtures.page('nothing', '<p>fixed</p><button>아무것도 안 함</button>');
      case '/covered':
        return Fixtures.page(
          'covered',
          `<button onclick="document.body.append('눌림')">가려진</button><div style="position:fixed;inset:0;background:#fff"></div>`,
        );
      case '/long-top':
        return Fixtures.page(
          'long',
          `<button onclick="document.querySelector('p:last-of-type').textContent = 'tail changed'">끝 바꾸기</button>${Array.from({ length: 1500 }, (_, i) => `<p>paragraph number ${i}</p>`).join('')}`,
        );
      case '/captcha-button':
        return Fixtures.page(
          'captcha',
          '<button>그냥 버튼</button><iframe src="/recaptcha/api2/anchor?size=normal" width="300" height="80"></iframe>',
        );
      case '/recaptcha/api2/anchor':
        return Fixtures.page('anchor', 'i am not a robot');
      case '/tab':
        return Fixtures.page('tab', '<a href="/second" target="_blank">열기</a>');
      case '/second':
        return Fixtures.page('second', '<p>second page</p>');
      case '/type':
        return Fixtures.page('type', '<label>검색어<input type="text" id="q" name="note"></label>');
      case '/enter':
        return Fixtures.page(
          'enter',
          '<form method="get" action="/result"><label>찾기<input type="text" name="q"></label></form>',
        );
      case '/result':
        return Fixtures.page('result', '<p>result page</p>');
      case '/guarded':
        return Fixtures.page('guarded', '<label>비밀번호<input type="password" id="p"></label>');
      case '/confirm':
        return Fixtures.page(
          'confirm',
          `<button onclick="if (confirm('삭제할까요?')) document.body.append('삭제됨')">지우기</button>`,
        );
      case '/alert':
        return Fixtures.page('alert', `<button onclick="alert('안내'); document.body.append('알림끝')">알림</button>`);
      case '/facts':
        return Fixtures.page(
          'facts',
          `<a href="/orders" id="link">주문 내역</a>
          <form method="get" action="/list" role="search"><input type="search" name="q" aria-label="상품 검색"><button type="submit">조회</button></form>
          <form method="POST" action="/buy"><input type="text" name="n"><button type="submit">구매하기</button></form>
          <form method="post" action="/buy"><button type="submit" formmethod="get" formaction="/find">찾기</button></form>
          <button type="button" id="blank"></button>
          <button type="button" aria-labelledby="lbl">x</button><span id="lbl">라벨 이름</span>
          <input type="text" id="free" placeholder="메모">`,
        );
      case '/point':
        return Fixtures.page(
          'point',
          `<button style="position:absolute;left:100px;top:100px;width:120px;height:50px" onclick="document.body.append('찍힘')">점</button>`,
        );
      default:
        return null;
    }
  }

  public static respond(path: string, response: ServerResponse): void {
    if (path === '/forbidden') {
      response.writeHead(403, { 'content-type': 'text/html' });
      response.end(Fixtures.page('Access Denied', 'no'));
      return;
    }
    if (path === '/proxy-header') {
      response.writeHead(200, { 'content-type': 'text/html', 'x-kernel-proxy-error': 'provider_unreachable' });
      response.end(Fixtures.page('hello', 'hello'));
      return;
    }
    if (path === '/hang') {
      return;
    }
    const html = Fixtures.html(path);
    response.writeHead(html === null ? 404 : 200, { 'content-type': 'text/html; charset=utf-8' });
    response.end(html ?? Fixtures.page('missing', 'missing'));
  }
}

describe('PageOperator', () => {
  let server: Server;
  let origin: string;
  let page: Page;
  let session: BrowserSession;
  let reader: PageReader;
  let operator: PageOperator;
  let close: () => Promise<void>;

  const followActiveTab = (inner: BrowserSession): BrowserSession =>
    Object.create(inner, {
      execute: {
        value: (code: string, options?: { repeatable?: boolean }): Promise<CodeResult> =>
          inner.execute(`page = context.pages().at(-1);\n${code}`, options),
      },
    }) as BrowserSession;

  const withExecute = (inner: BrowserSession, execute: BrowserSession['execute']): BrowserSession =>
    Object.create(inner, { execute: { value: execute } }) as BrowserSession;

  const build = (inner: BrowserSession, captchaWaitMs = 500): void => {
    session = inner;
    reader = new PageReader(session, { captchaWaitMs, captchaPollMs: 100 });
    operator = new PageOperator(session, reader, {
      navigationMs: 1_500,
      actionMs: 1_000,
      changeWaitMs: 600,
      changePollMs: 100,
    });
  };

  const refOf = async (role: string, name: string): Promise<string> => {
    const view = await reader.read(1);
    const label = name === '' ? `${role} [` : `${role} "${name}"`;
    const line = view.text.split('\n').find((row) => row.includes(label));
    const ref = line?.match(/\[ref=(\w+)\]/)?.[1];
    if (!ref) {
      throw new Error(`no ${role} "${name}" in:\n${view.text}`);
    }
    return ref;
  };

  const bodyText = (): Promise<string> => page.evaluate(() => document.body.innerText);

  beforeAll(async () => {
    server = createServer((request, response) => {
      Fixtures.respond((request.url ?? '/').split('?')[0] ?? '/', response);
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    origin = `http://localhost:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });

  beforeEach(async () => {
    const local = await openLocalSession();
    page = local.page;
    close = local.close;
    build(followActiveTab(local.session));
  });

  afterEach(async () => {
    await close();
  });

  describe('open', () => {
    it('[when]:the page answers 403, [then]:it is blocked as access_denied', async () => {
      const view = await operator.open(`${origin}/forbidden`);

      expect(view).toMatchObject({ status: 'blocked', symptom: 'access_denied' });
    });

    it('[when]:the response carries the proxy error header, [then]:it is unreachable', async () => {
      const view = await operator.open(`${origin}/proxy-header`);

      expect(view.status).toBe('unreachable');
    });

    it('[when]:the connection is refused, [then]:it is unreachable and no error is thrown', async () => {
      const view = await operator.open('http://127.0.0.1:1/');

      expect(view.status).toBe('unreachable');
    });

    it('[when]:the navigation times out, [then]:it is unreachable', async () => {
      const view = await operator.open(`${origin}/hang`);

      expect(view).toMatchObject({ status: 'unreachable', url: `${origin}/hang` });
    });

    it('[when]:a page opens, [then]:its view and current url come back', async () => {
      const view = await operator.open(`${origin}/changes`);

      expect(view).toMatchObject({ status: 'ok', title: 'changes' });
      expect(await operator.currentUrl()).toBe(`${origin}/changes`);
    });
  });

  describe('click', () => {
    it('[when]:a click changes the page, [then]:it is done, changed and carries the new view', async () => {
      await operator.open(`${origin}/changes`);

      const result = await operator.click(await refOf('button', '추가'));

      expect(result).toMatchObject({ outcome: 'done', changed: true });
      expect(result.view?.text).toContain('다녀옴');
      expect(result.screenshot).toBeUndefined();
    });

    it('[when]:a click changes nothing, [then]:it is done, unchanged and carries a screenshot', async () => {
      await operator.open(`${origin}/nothing`);

      const result = await operator.click(await refOf('button', '아무것도 안 함'));

      expect(result).toMatchObject({ outcome: 'done', changed: false });
      expect(result.screenshot).toBeTruthy();
    });

    it('[when]:a cover hides the button, [then]:nothing is clicked and the outcome is not_started', async () => {
      await operator.open(`${origin}/covered`);

      const result = await operator.click(await refOf('button', '가려진'));

      expect(result).toMatchObject({ outcome: 'not_started', changed: false });
      expect(result.screenshot).toBeTruthy();
      expect(await bodyText()).not.toContain('눌림');
    }, 15_000);

    it('[when]:the ref is gone, [then]:the outcome is not_started', async () => {
      await operator.open(`${origin}/changes`);
      await reader.read(1);

      const result = await operator.click('e9999');

      expect(result).toMatchObject({ outcome: 'not_started', changed: false });
    });

    it('[when]:the click opens a new tab, [then]:that tab is the page and the result is changed', async () => {
      await operator.open(`${origin}/tab`);

      const result = await operator.click(await refOf('link', '열기'));

      expect(result).toMatchObject({ outcome: 'done', changed: true });
      expect(result.view?.url).toBe(`${origin}/second`);
      expect(await operator.currentUrl()).toBe(`${origin}/second`);
    });

    it('[when]:the connection is lost during the click, [then]:the outcome is unknown and it is sent once', async () => {
      await operator.open(`${origin}/changes`);
      const ref = await refOf('button', '추가');
      const clicks: string[] = [];
      const inner = session;
      build(
        withExecute(inner, (code, options) => {
          if (code.includes('.click(') && !code.includes('trial')) {
            clicks.push(code);
            return Promise.resolve({ ok: false, code: 'connection_lost' });
          }
          return inner.execute(code, options);
        }),
      );

      const result = await operator.click(ref);

      expect(result.outcome).toBe('unknown');
      expect(clicks).toHaveLength(1);
    });
  });

  describe('type', () => {
    it('[when]:Korean text with quotes is typed, [then]:the field holds exactly that text', async () => {
      await operator.open(`${origin}/type`);
      const text = `"안녕" '하세요' \`\${x}\` \\n</script>`;

      const result = await operator.type(await refOf('textbox', '검색어'), text, false);

      expect(result.outcome).toBe('done');
      expect(await page.inputValue('#q')).toBe(text);
    });

    it('[when]:Enter is pressed in a form, [then]:the form is submitted and the new page is returned', async () => {
      await operator.open(`${origin}/enter`);

      const result = await operator.type(await refOf('textbox', '찾기'), '사과', true);

      expect(result).toMatchObject({ outcome: 'done', changed: true });
      expect(result.view?.url).toBe(`${origin}/result?q=%EC%82%AC%EA%B3%BC`);
    });

    it('[when]:the field is guarded, [then]:nothing is typed and the outcome is not_started', async () => {
      await operator.open(`${origin}/guarded`);

      const result = await operator.type(await refOf('textbox', '비밀번호'), 'S3cret', false);

      expect(result).toMatchObject({ outcome: 'not_started', changed: false });
      expect(await page.inputValue('#p')).toBe('');
    });

    it('[when]:the ref is gone, [then]:the outcome is not_started', async () => {
      await operator.open(`${origin}/type`);
      await reader.read(1);

      const result = await operator.type('e9999', 'x', false);

      expect(result.outcome).toBe('not_started');
    });
  });

  describe('dialogs', () => {
    it('[when]:a confirm shows with no approval, [then]:it is dismissed, reported with its text and nothing changes', async () => {
      await operator.open(`${origin}/confirm`);

      const result = await operator.click(await refOf('button', '지우기'));

      expect(result.dialog).toEqual({ type: 'confirm', message: '삭제할까요?' });
      expect(result.changed).toBe(false);
      expect(await bodyText()).not.toContain('삭제됨');
    });

    it('[when]:the same confirm is approved, [then]:it is accepted and the page changes', async () => {
      await operator.open(`${origin}/confirm`);

      const result = await operator.click(await refOf('button', '지우기'), {
        type: 'confirm',
        message: '삭제할까요?',
      });

      expect(result).toMatchObject({ outcome: 'done', changed: true });
      expect(await bodyText()).toContain('삭제됨');
    });

    it('[when]:a different confirm text was approved, [then]:it is not accepted', async () => {
      await operator.open(`${origin}/confirm`);

      const result = await operator.click(await refOf('button', '지우기'), {
        type: 'confirm',
        message: '결제할까요?',
      });

      expect(result.changed).toBe(false);
      expect(result.dialog).toEqual({ type: 'confirm', message: '삭제할까요?' });
      expect(await bodyText()).not.toContain('삭제됨');
    });

    it("[when]:'any' is approved, [then]:any confirm is accepted", async () => {
      await operator.open(`${origin}/confirm`);

      await operator.click(await refOf('button', '지우기'), 'any');

      expect(await bodyText()).toContain('삭제됨');
    });

    it('[when]:an alert shows, [then]:it is accepted and reported', async () => {
      await operator.open(`${origin}/alert`);

      const result = await operator.click(await refOf('button', '알림'));

      expect(result.dialog).toEqual({ type: 'alert', message: '안내' });
      expect(await bodyText()).toContain('알림끝');
    });
  });

  describe('mouse', () => {
    it('[when]:the mouse clicks a button, [then]:the change is reported', async () => {
      await operator.open(`${origin}/point`);

      const result = await operator.clickAt(150, 120, null);

      expect(result).toMatchObject({ outcome: 'done', changed: true });
      expect(result.view?.text).toContain('찍힘');
    });

    it('[when]:the mouse clicks empty space, [then]:nothing changed and a screenshot is returned', async () => {
      await operator.open(`${origin}/point`);

      const result = await operator.clickAt(900, 600, null);

      expect(result).toMatchObject({ outcome: 'done', changed: false });
      expect(result.screenshot).toBeTruthy();
    });

    it('[when]:the mouse drags over empty space, [then]:nothing changed', async () => {
      await operator.open(`${origin}/point`);

      const result = await operator.drag({ x: 600, y: 500 }, { x: 800, y: 500 });

      expect(result).toMatchObject({ outcome: 'done', changed: false });
    });

    it('[when]:the page scrolls, [then]:a screenshot comes back', async () => {
      await operator.open(`${origin}/point`);

      expect(await operator.scroll(400, 400, 3)).toBeTruthy();
    });
  });

  describe('inspect', () => {
    beforeEach(async () => {
      await operator.open(`${origin}/facts`);
    });

    it('[when]:the element is a link, [then]:the facts hold its name and resolved href', async () => {
      const facts = await operator.inspect(await refOf('link', '주문 내역'));

      expect(facts).toMatchObject({
        name: '주문 내역',
        tag: 'a',
        role: 'link',
        href: `${origin}/orders`,
        formMethod: null,
        formAction: null,
        isGuarded: false,
        pageUrl: `${origin}/facts`,
      });
    });

    it('[when]:the submit button is in a GET form, [then]:the method is get and the action is the form action', async () => {
      const facts = await operator.inspect(await refOf('button', '조회'));

      expect(facts).toMatchObject({
        inputType: 'submit',
        formMethod: 'get',
        formAction: `${origin}/list`,
        isSearch: true,
      });
    });

    it('[when]:the submit button is in a POST form, [then]:the method is post', async () => {
      const facts = await operator.inspect(await refOf('button', '구매하기'));

      expect(facts).toMatchObject({
        inputType: 'submit',
        formMethod: 'post',
        formAction: `${origin}/buy`,
        isSearch: false,
      });
    });

    it('[when]:the button overrides method and action, [then]:the facts follow the button', async () => {
      const facts = await operator.inspect(await refOf('button', '찾기'));

      expect(facts).toMatchObject({ formMethod: 'get', formAction: `${origin}/find` });
    });

    it('[when]:the element is a search field, [then]:it is a search field named by its aria-label', async () => {
      const facts = await operator.inspect(await refOf('searchbox', '상품 검색'));

      expect(facts).toMatchObject({
        name: '상품 검색',
        tag: 'input',
        inputType: 'search',
        isSearch: true,
        formMethod: 'get',
      });
    });

    it('[when]:the button has no name, [then]:the name is empty', async () => {
      const facts = await operator.inspect(await refOf('button', ''));

      expect(facts).toMatchObject({ name: '', tag: 'button', inputType: 'button', formMethod: null });
    });

    it('[when]:aria-labelledby names the button, [then]:the name is the referenced text', async () => {
      const facts = await operator.inspect(await refOf('button', '라벨 이름'));

      expect(facts?.name).toBe('라벨 이름');
    });

    it('[when]:a text input has only a placeholder, [then]:the placeholder is the name and it is not guarded', async () => {
      const facts = await operator.inspect(await refOf('textbox', '메모'));

      expect(facts).toMatchObject({ name: '메모', isGuarded: false, isSearch: false });
    });

    it('[when]:the ref is gone, [then]:the facts are null', async () => {
      expect(await operator.inspect('e9999')).toBeNull();
    });

    it('[when]:the field is a password field, [then]:it is guarded', async () => {
      await operator.open(`${origin}/guarded`);

      const facts = await operator.inspect(await refOf('textbox', '비밀번호'));

      expect(facts?.isGuarded).toBe(true);
    });
  });

  it('[when]:a click changes only the last part of a long page, [then]:the change is seen', async () => {
    await operator.open(`${origin}/long-top`);

    const result = await operator.click(await refOf('button', '끝 바꾸기'));

    expect(result).toMatchObject({ outcome: 'done', changed: true });
  });

  it('[when]:a click runs on a page with a captcha, [then]:it finishes without the captcha wait', async () => {
    await operator.open(`${origin}/captcha-button`);
    const ref = await refOf('button', '그냥 버튼');
    build(session, 30_000);
    const started = Date.now();

    const result = await operator.click(ref);

    expect(result.changed).toBe(false);
    expect(Date.now() - started).toBeLessThan(8_000);
  }, 20_000);

  it('[when]:the gate is locked, [then]:an action is refused', async () => {
    await operator.open(`${origin}/changes`);
    const ref = await refOf('button', '추가');
    reader.lock();

    await expect(operator.click(ref)).rejects.toBeInstanceOf(SecretOnPageError);
    expect(await bodyText()).not.toContain('다녀옴');
  });

  it('[when]:a ref holds model text with quotes, [then]:it never runs as code', async () => {
    await operator.open(`${origin}/changes`);
    await reader.read(1);

    const result = await operator.click(`e1"); document.title = "pwned"; ("`);

    expect(result.outcome).toBe('not_started');
    expect(await page.title()).toBe('changes');
  });
});
