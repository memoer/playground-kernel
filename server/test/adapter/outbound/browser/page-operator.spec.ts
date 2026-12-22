import { createServer, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Page } from 'playwright';
import type { BrowserSession, CodeResult } from '@/adapter/outbound/browser/browser-driver.js';
import { PageOperator } from '@/adapter/outbound/browser/page-operator.js';
import { PageReader } from '@/adapter/outbound/browser/page-reader.js';
import { SecretOnPageError } from '@/application/port/outbound/secret-on-page-error.js';
import { openLocalSession } from '../../../__support__/local-browser.js';

class Fixtures {
  private static page(title: string, body: string): string {
    return `<!doctype html><html><head><title>${title}</title></head><body>${body}</body></html>`;
  }

  private static nested(frames: number): string {
    if (frames === 0) {
      return '<button style="position:absolute;left:0;top:0;width:100px;height:30px">깊은 곳</button>';
    }
    const inner = Fixtures.nested(frames - 1)
      .replaceAll('&', '&amp;')
      .replaceAll('"', '&quot;');
    return `<iframe style="position:absolute;left:0;top:0;width:300px;height:200px;border:0" srcdoc="${inner}"></iframe>`;
  }

  private static scaled(style: string): string {
    return Fixtures.page(
      'scaled',
      `<iframe src="/scaled-inner" style="position:absolute;left:100px;top:100px;width:400px;height:300px;border:20px solid;padding:10px;${style}"></iframe>`,
    );
  }

  private static html(path: string): string | null {
    switch (path) {
      case '/rows':
        return Fixtures.page(
          'rows',
          `<style>
            .row { position: absolute; left: 20px; width: 400px; height: 40px; margin: 0; padding: 0; border: 0; overflow: hidden; cursor: pointer }
            .icon { position: absolute; left: 300px; top: 0; display: block; width: 20px; height: 20px; background: #000 }
          </style>
          <div class="row" style="top:20px"><span>김철수 010</span><i class="icon" title="삭제"></i></div>
          <div class="row" style="top:80px"><span>김철수 010</span><svg class="icon" aria-label="삭제"><rect width="20" height="20"/></svg></div>
          <div class="row" style="top:140px"><span>김철수 010</span><span style="position:absolute;left:300px">편집</span></div>
          <div class="row" style="top:200px" onclick="void 0"><span>김철수 010</span><i class="icon" title="삭제"></i></div>
          <div class="row" style="top:260px"><span>${'긴 설명 '.repeat(60)}</span><i class="icon" title="삭제"></i></div>
          <button class="row" style="top:320px"><i class="icon" title="즐겨찾기"></i>저장</button>
          <div class="row" style="top:380px">바깥 행<div style="cursor:auto"><div style="cursor:pointer"><span>열기</span> <b>상세</b></div></div></div>`,
        );
      case '/custom':
        return Fixtures.page(
          'custom',
          `<style>.box { position: absolute; left: 20px; width: 600px; height: 60px; overflow: hidden }</style>
          <div class="box" style="top:20px" role="menuitemcheckbox"><i></i>${'알림 받기 '.repeat(15)}</div>
          <div class="box" style="top:100px" role="menuitemradio"><i></i>${'최신 순서 '.repeat(15)}</div>
          <div class="box" style="top:180px" role="treeitem"><i></i>${'받은 문서 '.repeat(15)}</div>
          <div class="box" style="top:260px" onclick="void 0"><i></i>${'주문 열기 '.repeat(15)}</div>
          <div class="box" style="top:340px"><span>10,000원</span> <b>결제</b></div>
          <div class="box" style="top:420px"><i></i>${'가'.repeat(60)}</div>
          <div class="box" style="top:500px"><i></i>${'나'.repeat(61)}</div>`,
        );
      case '/short':
        return Fixtures.page('short', '<div><p>결제 안내</p></div>');
      case '/pointed-body':
        return Fixtures.page(
          'pointed body',
          `<style>body { cursor: pointer }</style>
          <div style="position:absolute;left:20px;top:20px;width:600px;height:300px"><p style="width:200px">${'삭제할 항목이 있습니다 '.repeat(6)}</p></div>`,
        );
      case '/scaled-transform':
        return Fixtures.scaled('transform:scale(0.5);transform-origin:0 0');
      case '/scaled-zoom':
        return Fixtures.scaled('zoom:0.5');
      case '/scaled-inner':
        return Fixtures.page(
          'inner',
          `<style>button { position: absolute; left: 0; width: 300px; height: 150px }</style>
          <button style="top:0" onclick="parent.document.body.append('위 눌림')">위</button>
          <button style="top:150px" onclick="parent.document.body.append('아래 눌림')">아래</button>`,
        );
      case '/targets':
        return Fixtures.page(
          'targets',
          `<style>.at { position: absolute; top: 20px; width: 120px; height: 40px; margin: 0; box-sizing: border-box }</style>
          <button class="at" style="left:20px">저장</button>
          <div style="cursor:pointer"><button class="at" style="left:160px;text-align:left;border:0;padding:0"><span style="display:inline-block;width:20px;height:20px;background:#000"></span>삭제</button>행 전체</div>
          <a class="at" style="left:300px" href="/orders">주문 내역</a>
          <div class="at" style="left:440px;cursor:pointer"><span>장바구니</span> <b>비우기</b></div>
          <label class="at" style="left:580px" for="agree">약관 동의</label><input type="checkbox" id="agree" style="position:absolute;left:720px;top:20px">
          <div class="at" style="left:860px" id="shadow"></div>
          <input class="at" style="left:1000px" type="password">
          <form method="post" action="/delete"><div style="position:absolute;left:20px;top:200px;width:600px;height:300px"><p style="width:200px">${'삭제할 항목이 있습니다 '.repeat(6)}</p></div></form>
          <canvas style="position:absolute;left:700px;top:200px;width:200px;height:100px"></canvas>
          <button class="at" style="left:20px;top:600px" onclick="document.body.append('위 눌림')">위</button>
          <button class="at" style="left:20px;top:687px" onclick="document.body.append('아래 눌림')">아래</button>
          <script>document.querySelector('#shadow').attachShadow({ mode: 'open' }).innerHTML = '<button style="width:120px;height:40px">그림자</button>';</script>`,
        );
      case '/components':
        return Fixtures.page(
          'components',
          `<div id="slotted" style="position:absolute;left:20px;top:20px"><span slot="icon" style="display:inline-block;width:20px;height:20px;background:#000"></span>계정 삭제</div>
          <div id="labelled" style="position:absolute;left:300px;top:20px;width:120px;height:40px;cursor:pointer"></div>
          <div id="panel" style="position:absolute;left:20px;top:200px;width:600px;height:300px"></div>
          <script>
            const shadowOf = (id, html) => (document.querySelector(id).attachShadow({ mode: 'open' }).innerHTML = html);
            shadowOf('#slotted', '<button style="width:160px;height:40px;text-align:left;border:0;padding:0"><slot name="icon"></slot><slot></slot></button>');
            shadowOf('#labelled', '<style>div { height: 40px }</style><div><span>회원 탈퇴</span></div>');
            shadowOf('#panel', '<p style="width:200px">${'삭제할 항목이 있습니다 '.repeat(6)}</p>');
          </script>`,
        );
      case '/framed':
        return Fixtures.page(
          'framed',
          `<iframe src="/frame-inner" title="틀" style="position:absolute;left:100px;top:100px;width:300px;height:200px;border:20px solid;padding:10px"></iframe>`,
        );
      case '/frame-inner':
        return Fixtures.page(
          'inner',
          `<button style="position:absolute;left:0;top:0;width:100px;height:30px">틀 안</button><button style="position:absolute;left:0;top:40px;width:100px;height:30px">틀 아래</button>`,
        );
      case '/five-frames':
        return Fixtures.page('five frames', Fixtures.nested(5));
      case '/six-frames':
        return Fixtures.page('six frames', Fixtures.nested(6));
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
    switch (path) {
      case '/forbidden':
        response.writeHead(403, { 'content-type': 'text/html' });
        response.end(Fixtures.page('Access Denied', 'no'));
        return;
      case '/proxy-header':
        response.writeHead(200, { 'content-type': 'text/html', 'x-kernel-proxy-error': 'provider_unreachable' });
        response.end(Fixtures.page('hello', 'hello'));
        return;
      case '/hang':
        return;
      default: {
        const html = Fixtures.html(path);
        response.writeHead(html === null ? 404 : 200, { 'content-type': 'text/html; charset=utf-8' });
        response.end(html ?? Fixtures.page('missing', 'missing'));
      }
    }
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

  describe('inspectAt', () => {
    beforeEach(async () => {
      await operator.open(`${origin}/targets`);
    });

    it('[when]:the point is on a button, [then]:the facts name it', async () => {
      const facts = await operator.inspectAt(80, 40);

      expect(facts).toMatchObject({ name: '저장', tag: 'button', pageUrl: `${origin}/targets` });
    });

    it('[when]:the point is on an icon inside a button in a clickable row, [then]:the button is the target', async () => {
      const facts = await operator.inspectAt(170, 40);

      expect(facts).toMatchObject({ name: '삭제', tag: 'button' });
    });

    it('[when]:the point is on a link, [then]:the facts hold its name and address', async () => {
      const facts = await operator.inspectAt(320, 30);

      expect(facts).toMatchObject({ name: '주문 내역', tag: 'a', href: `${origin}/orders` });
    });

    it('[when]:the point is inside a clickable div without a role, [then]:the whole div is named', async () => {
      const facts = await operator.inspectAt(450, 28);

      expect(facts).toMatchObject({ name: '장바구니 비우기', tag: 'div', role: null });
    });

    it('[when]:the point is on a label, [then]:its control is the target', async () => {
      const facts = await operator.inspectAt(590, 30);

      expect(facts).toMatchObject({ name: '약관 동의', tag: 'input', inputType: 'checkbox' });
    });

    it('[when]:the button is in an open shadow root, [then]:the facts name it', async () => {
      const facts = await operator.inspectAt(920, 40);

      expect(facts).toMatchObject({ name: '그림자', tag: 'button' });
    });

    it('[when]:the field at the point is a password field, [then]:it is guarded', async () => {
      const facts = await operator.inspectAt(1060, 40);

      expect(facts).toMatchObject({ tag: 'input', isGuarded: true });
    });

    it('[when]:the point is empty space over a container with text, [then]:there is no name, address or form', async () => {
      const facts = await operator.inspectAt(500, 400);

      expect(facts).toMatchObject({ name: '', tag: 'div', href: null, formMethod: null, formAction: null });
    });

    it('[when]:the point is on a canvas, [then]:the name is empty', async () => {
      const facts = await operator.inspectAt(800, 250);

      expect(facts).toMatchObject({ name: '', tag: 'canvas' });
    });

    it('[when]:the point is outside the page, [then]:the facts are null', async () => {
      expect(await operator.inspectAt(2000, 2000)).toBeNull();
    });

    it.each([
      { y: 620, name: '위' },
      { y: 707, name: '아래' },
    ])('[when]:two buttons are stacked, [then]:the one named $name at y $y is the one pressed', async ({ y, name }) => {
      const facts = await operator.inspectAt(80, y);
      await operator.clickAt(80, y, null);

      expect(facts?.name).toBe(name);
      expect(await bodyText()).toContain(`${name} 눌림`);
    });
  });

  describe('inspectAt in web components', () => {
    beforeEach(async () => {
      await operator.open(`${origin}/components`);
    });

    it.each([
      { part: 'icon', x: 30 },
      { part: 'text', x: 50 },
    ])('[when]:the point is on the slotted $part of a button, [then]:the button is named', async ({ x }) => {
      const facts = await operator.inspectAt(x, 40);

      expect(facts).toMatchObject({ name: '계정 삭제', tag: 'button' });
    });

    it('[when]:a clickable host draws its label in its shadow root, [then]:the label is the name', async () => {
      const facts = await operator.inspectAt(320, 30);

      expect(facts).toMatchObject({ name: '회원 탈퇴', tag: 'div' });
    });

    it('[when]:the point is empty space in a host with shadow content, [then]:the name is empty', async () => {
      const facts = await operator.inspectAt(500, 400);

      expect(facts).toMatchObject({ name: '', tag: 'div' });
    });
  });

  describe('inspectAt in frames', () => {
    it('[when]:the button is in an iframe with a border and padding, [then]:it is named with the main page address', async () => {
      await operator.open(`${origin}/framed`);

      const facts = await operator.inspectAt(180, 145);

      expect(facts).toMatchObject({ name: '틀 안', tag: 'button', pageUrl: `${origin}/framed` });
    });

    it('[when]:the point is on the border of an iframe, [then]:the iframe is the target', async () => {
      await operator.open(`${origin}/framed`);

      const facts = await operator.inspectAt(105, 105);

      expect(facts).toMatchObject({ tag: 'iframe' });
    });

    it.each([
      { page: 'five-frames', tag: 'button' },
      { page: 'six-frames', tag: 'iframe' },
    ])('[when]:the button is in $page, [then]:the target is the $tag', async ({ page: path, tag }) => {
      await operator.open(`${origin}/${path}`);

      const facts = await operator.inspectAt(20, 10);

      expect(facts?.tag).toBe(tag);
    });
  });

  describe('inspectAt in clickable rows', () => {
    beforeEach(async () => {
      await operator.open(`${origin}/rows`);
    });

    it.each([
      { what: 'an icon with a title', y: 30 },
      { what: 'a drawing with a label', y: 90 },
      { what: 'an icon in a row with a click handler', y: 210 },
    ])('[when]:the point is on $what, [then]:its name comes before the row name', async ({ y }) => {
      const facts = await operator.inspectAt(330, y);

      expect(facts?.name).toBe('삭제 (김철수 010)');
    });

    it('[when]:the point is on a text inside a row, [then]:that text comes before the row name', async () => {
      const facts = await operator.inspectAt(330, 150);

      expect(facts?.name).toBe('편집 (김철수 010편집)');
    });

    it('[when]:the row name already starts with the text at the point, [then]:it is not repeated', async () => {
      const facts = await operator.inspectAt(30, 150);

      expect(facts?.name).toBe('김철수 010편집');
    });

    it('[when]:the row name is longer than the limit, [then]:the name of the part still comes first', async () => {
      const facts = await operator.inspectAt(330, 270);

      expect(facts?.name).toMatch(/^삭제 \(긴 설명/);
      expect(facts?.name).toHaveLength(200);
    });

    it('[when]:the point is on a titled icon inside a button, [then]:the button keeps its own name', async () => {
      const facts = await operator.inspectAt(330, 330);

      expect(facts).toMatchObject({ name: '저장', tag: 'button' });
    });

    it('[when]:a pointer cursor starts again inside a row, [then]:the nearest start is the target', async () => {
      const facts = await operator.inspectAt(30, 410);

      expect(facts?.name).toBe('열기 상세');
    });
  });

  describe('inspectAt on custom controls', () => {
    beforeEach(async () => {
      await operator.open(`${origin}/custom`);
    });

    it.each([
      { control: 'role menuitemcheckbox', y: 50, name: '알림 받기' },
      { control: 'role menuitemradio', y: 130, name: '최신 순서' },
      { control: 'role treeitem', y: 210, name: '받은 문서' },
      { control: 'a click handler', y: 290, name: '주문 열기' },
    ])('[when]:a long element has $control, [then]:it is the target', async ({ y, name }) => {
      const facts = await operator.inspectAt(610, y);

      expect(facts?.name).toContain(name);
    });

    it('[when]:nothing says the element is a control and its text is short, [then]:the text is the name', async () => {
      const facts = await operator.inspectAt(610, 370);

      expect(facts).toMatchObject({ name: '10,000원 결제', tag: 'div' });
    });

    it.each([
      { length: 60, y: 450, name: '가'.repeat(60) },
      { length: 61, y: 530, name: '' },
    ])('[when]:such a text has $length characters, [then]:the name is "$name"', async ({ y, name }) => {
      const facts = await operator.inspectAt(610, y);

      expect(facts?.name).toBe(name);
    });

    it('[when]:the point is below the body of a short page, [then]:the name is empty', async () => {
      await operator.open(`${origin}/short`);

      const facts = await operator.inspectAt(100, 600);

      expect(facts).toMatchObject({ name: '', tag: 'html' });
    });

    it('[when]:the pointer cursor is inherited from the body, [then]:no container becomes the target', async () => {
      await operator.open(`${origin}/pointed-body`);

      const facts = await operator.inspectAt(500, 300);

      expect(facts).toMatchObject({ name: '', tag: 'div' });
    });
  });

  describe('inspectAt in scaled frames', () => {
    it.each([
      { path: 'scaled-transform', x: 150, y: 200 },
      { path: 'scaled-zoom', x: 100, y: 150 },
    ])('[when]:the frame is $path, [then]:the named button is the one pressed', async ({ path, x, y }) => {
      await operator.open(`${origin}/${path}`);
      await page.frameLocator('iframe').getByText('아래').waitFor();

      const facts = await operator.inspectAt(x, y);
      await operator.clickAt(x, y, null);

      expect(facts?.name).toBe('아래');
      expect(await bodyText()).toContain('아래 눌림');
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

    const result = await operator.click(ref);

    expect(result.changed).toBe(false);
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
