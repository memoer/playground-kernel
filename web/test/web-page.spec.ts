import { expect as pw } from 'playwright/test';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { FakeApi, makeQuestion, type Option, type Question } from './support/fake-api.ts';

const api = new FakeApi();
let browser: Browser;
let context: BrowserContext;
let page: Page;

const openSignedIn = async (resumeConversation = true): Promise<void> => {
  if (resumeConversation) {
    await context.addInitScript(() => {
      if (!sessionStorage.getItem('conversationId')) {
        sessionStorage.setItem('conversationId', 'conv-1');
      }
    });
  }
  await page.goto(api.origin);
  await page.getByLabel('접근 키').fill(api.key);
  await page.getByRole('button', { name: '시작하기' }).click();
  await page.getByRole('log').waitFor();
};

beforeAll(async () => {
  await api.start();
  browser = await chromium.launch();
});

afterAll(async () => {
  await browser.close();
  await api.stop();
}, 30_000);

beforeEach(async () => {
  api.reset();
  context = await browser.newContext({ viewport: { width: 390, height: 800 } });
  page = await context.newPage();
});

afterEach(async () => {
  await context.close();
});

describe('web page', () => {
  it('[when]:the access key is wrong, [then]:shows an error and keeps the key out of storage', async () => {
    await page.goto(api.origin);
    await page.getByLabel('접근 키').fill('wrong-key');
    await page.getByRole('button', { name: '시작하기' }).click();

    await pw(page.getByRole('alert')).toContainText('접근 키가 올바르지 않아요');
    expect(await page.evaluate(() => sessionStorage.length)).toBe(0);
    expect(await page.getByRole('log').count()).toBe(0);
  });

  it('[when]:the access key is right, [then]:keeps it in sessionStorage and shows the chat', async () => {
    await openSignedIn();

    expect(await page.evaluate(() => sessionStorage.getItem('accessKey'))).toBe(api.key);
    expect(await page.evaluate(() => localStorage.length)).toBe(0);
  });

  it('[when]:a message is sent and the run answers, [then]:shows both bubbles and the status line', async () => {
    await openSignedIn(false);
    api.onMessage = (body) => {
      api.activeRunId = 'run-1';
      api.push('user_message', { text: body.text });
      api.push('run_started', { runId: 'run-1' });
      api.push('step', { runId: 'run-1', text: '✓ 로그인 상태를 기억해 둘게요' });
      api.push('run_ended', { runId: 'run-1', status: 'completed', answer: '오늘 매출은 10만원이에요' });
      api.activeRunId = null;
      return { status: 202, body: { runId: 'run-1' } };
    };

    await page.getByLabel('메시지').fill('오늘 매출 알려줘');
    await page.getByRole('button', { name: '보내기' }).click();

    await pw(page.locator('.bubble.user')).toHaveText('오늘 매출 알려줘');
    await pw(page.locator('.status-line')).toHaveText('✓ 로그인 상태를 기억해 둘게요');
    await pw(page.locator('.bubble.agent')).toHaveText('오늘 매출은 10만원이에요');
    expect(api.calls('POST', /^\/conversations$/)).toHaveLength(1);
    const sent = api.calls('POST', /\/messages$/)[0]!;
    expect(sent.body.text).toBe('오늘 매출 알려줘');
    expect(typeof sent.body.clientMessageId).toBe('string');
  });

  it('[when]:an image event arrives, [then]:the image loads inside the chat with its caption', async () => {
    api.push('image', { runId: 'run-1', imageId: 'img-1', caption: '매출 화면' });
    await openSignedIn();

    const image = page.locator('.chat-image img');
    await pw(image).toHaveAttribute('alt', '매출 화면');
    await expect.poll(() => image.evaluate((el: HTMLImageElement) => el.naturalWidth)).toBeGreaterThan(0);
    const fetched = api.calls('GET', /\/images\/img-1$/)[0]!;
    expect(fetched.auth).toBe(`Bearer ${api.key}`);
  });

  it('[when]:an image is still loading, [then]:its caption is under the image box', async () => {
    await page.route('**/images/img-1', () => undefined);
    api.push('image', { runId: 'run-1', imageId: 'img-1', caption: '매출 화면' });
    await openSignedIn();

    const imageBox = (await page.locator('.chat-image img').boundingBox())!;
    const captionBox = (await page.locator('.chat-image figcaption').boundingBox())!;
    expect(captionBox.y).toBeGreaterThanOrEqual(imageBox.y + imageBox.height);
  });

  it('[when]:markup is in a message, a step and a question, [then]:it is shown as plain text', async () => {
    const hostile = '<img src=x onerror="window.pwned=1"><b>굵게</b>';
    api.push('user_message', { text: hostile });
    api.push('step', { runId: 'run-1', text: hostile });
    api.ask(makeQuestion('ask_user', [{ id: 'option_1', label: hostile }], { text: hostile }));
    await openSignedIn();

    await pw(page.locator('.bubble.user')).toHaveText(hostile);
    await pw(page.locator('.status-line')).toHaveText(hostile);
    expect(await page.locator('#chat img, #chat b').count()).toBe(0);
    expect(await page.evaluate(() => (window as unknown as { pwned?: number }).pwned)).toBeUndefined();
  });

  it('[when]:the page reloads in the middle of a run, [then]:shows the same chat and the same open question', async () => {
    api.push('user_message', { text: '조회해줘' });
    api.push('run_started', { runId: 'run-1' });
    api.push('step', { runId: 'run-1', text: '사이트를 여는 중' });
    api.ask(
      makeQuestion('approve_action', [
        { id: 'approve', label: '허용' },
        { id: 'reject', label: '거절' },
      ]),
    );
    await openSignedIn();
    await page.getByRole('button', { name: /허용/ }).waitFor();
    const before = await page.locator('#chat').innerText();

    await page.reload();
    await page.getByRole('button', { name: /허용/ }).waitFor();

    expect(await page.locator('#chat').innerText()).toBe(before);
    expect(await page.locator('.bubble.user').count()).toBe(1);
    expect(await page.locator('.card.open').count()).toBe(1);
  });

  it('[when]:an answer button is pressed twice fast, [then]:one answer is sent', async () => {
    api.answerDelayMs = 300;
    api.ask(
      makeQuestion('approve_action', [
        { id: 'approve', label: '허용' },
        { id: 'reject', label: '거절' },
      ]),
    );
    await openSignedIn();

    await page.getByRole('button', { name: /허용/ }).dblclick();
    await pw(page.locator('.card.closed')).toBeVisible();

    expect(api.calls('POST', /\/answer$/)).toHaveLength(1);
  });

  it('[when]:the server says a run is active in another conversation, [then]:names that conversation', async () => {
    await openSignedIn();
    api.onMessage = () => ({
      status: 409,
      body: { code: 'RUN_IN_PROGRESS', message: 'busy', activeConversationId: 'conv-other', activeRunId: 'run-9' },
    });

    await page.getByLabel('메시지').fill('안녕');
    await page.getByRole('button', { name: '보내기' }).click();

    await pw(page.getByRole('alert')).toContainText('conv-other');
  });

  it('[when]:a closed question is in the chat, [then]:it stays and shows what was chosen', async () => {
    api.ask(
      makeQuestion('approve_action', [
        { id: 'approve', label: '허용', recommended: true },
        { id: 'reject', label: '거절' },
      ]),
    );
    await openSignedIn();
    await pw(page.getByText('추천')).toBeVisible();

    await page.getByRole('button', { name: /허용/ }).click();

    const card = page.locator('.card.closed');
    await pw(card).toContainText('question for approve_action');
    await pw(card).toContainText('허용');
    expect(await card.getByRole('button').count()).toBe(0);
  });

  it('[when]:no run is active, [then]:stops asking for events', async () => {
    api.push('user_message', { text: 'hi' });
    api.push('run_started', { runId: 'run-1' });
    api.activeRunId = 'run-1';
    await page.clock.install();
    await openSignedIn();
    api.push('run_ended', { runId: 'run-1', status: 'completed', answer: '끝' });
    api.activeRunId = null;
    await page.clock.runFor(1000);
    await pw(page.locator('.bubble.agent')).toHaveText('끝');
    await page.clock.runFor(300);
    const settled = api.calls('GET', /\/events$/).length;

    await page.clock.runFor(2300);
    await page.evaluate(() => fetch('/me'));

    expect(api.calls('GET', /\/events$/).length).toBe(settled);
  });

  it('[when]:a poll of the old conversation answers after a switch, [then]:its events stay out of the new chat', async () => {
    api.push('user_message', { text: '첫 질문' });
    api.push('run_started', { runId: 'run-1' });
    api.ask(makeQuestion('ask_user', [{ id: 'text', label: '직접 입력하기' }], { allowsText: true }));
    api.pushOther('user_message', { text: '다른 대화' });
    await openSignedIn();
    let release!: () => void;
    api.holdNextEvents = new Promise<void>((resolve) => {
      release = resolve;
    });
    await expect.poll(() => api.heldEvents, { timeout: 4000 }).toBe(1);
    api.refuseAnswer = { status: 410, code: 'QUESTION_EXPIRED' };
    api.onMessage = () => ({
      status: 409,
      body: { code: 'RUN_IN_PROGRESS', message: 'busy', activeConversationId: 'conv-other', activeRunId: 'run-2' },
    });
    await page.getByLabel('메시지').fill('안녕');
    await page.getByRole('button', { name: '보내기' }).click();
    await page.getByRole('button', { name: '그 대화로 이동' }).click();
    await pw(page.locator('.bubble.user')).toHaveText('다른 대화');

    api.push('step', { runId: 'run-1', text: '옛 대화 소식 1' });
    api.push('step', { runId: 'run-1', text: '옛 대화 소식 2' });
    api.push('step', { runId: 'run-1', text: '옛 대화 소식 3' });
    release();
    api.pushOther('step', { runId: 'run-2', text: '새 대화 소식' });

    await pw(page.locator('.status-line')).toHaveText('새 대화 소식');
    expect(await page.getByText('옛 대화 소식', { exact: false }).count()).toBe(0);
  }, 15_000);

  it('[when]:a poll never gets an answer, [then]:it gives up and the next poll shows new events', async () => {
    await context.addInitScript(() => {
      const original = AbortSignal.timeout.bind(AbortSignal);
      AbortSignal.timeout = (ms: number) => original(Math.min(ms, 400));
    });
    api.push('user_message', { text: '조회해줘' });
    api.push('run_started', { runId: 'run-1' });
    api.activeRunId = 'run-1';
    await openSignedIn();
    api.holdNextEvents = new Promise<void>(() => undefined);
    await expect.poll(() => api.heldEvents, { timeout: 4000 }).toBe(1);

    api.push('step', { runId: 'run-1', text: '멈춘 뒤에 도착' });

    await pw(page.locator('.status-line')).toHaveText('멈춘 뒤에 도착', { timeout: 6000 });
  }, 15_000);

  describe('question kinds', () => {
    const approve = [
      { id: 'approve', label: '허용' },
      { id: 'reject', label: '거절' },
    ];
    const cases: {
      kind: string;
      options: Option[];
      extra?: Partial<Question>;
      press: string;
      expectId: string;
      text?: string;
    }[] = [
      { kind: 'approve_action', options: approve, press: '허용', expectId: 'approve' },
      {
        kind: 'confirm_site',
        options: [
          { id: 'yes', label: '맞아요' },
          { id: 'no', label: '아니에요' },
        ],
        extra: { allowsText: true },
        press: '아니에요',
        expectId: 'no',
        text: 'https://example.com',
      },
      {
        kind: 'login_method',
        options: [
          { id: 'password', label: '비밀번호로 로그인', recommended: true },
          { id: 'method_1', label: '카카오로 로그인' },
          { id: 'forgot', label: '비밀번호를 잊었어요' },
          { id: 'cancel', label: '그만할래요' },
        ],
        press: '카카오로 로그인',
        expectId: 'method_1',
      },
      {
        kind: 'save_login',
        options: [
          { id: 'keep', label: '기억해 둘게요' },
          { id: 'discard', label: '기억하지 않아요' },
        ],
        press: '기억해 둘게요',
        expectId: 'keep',
      },
    ];

    it.each(cases.filter((c) => c.text === undefined))(
      '[when]:a $kind question is answered, [then]:sends the chosen option',
      async (c) => {
        api.ask(makeQuestion(c.kind, c.options, c.extra));
        await openSignedIn();

        await page.getByRole('button', { name: new RegExp(c.press) }).click();

        await pw(page.locator('.card.closed')).toContainText(c.press);
        const sent = api.calls('POST', /\/answer$/)[0]!;
        expect(sent.path).toBe('/conversations/conv-1/questions/q-1/answer');
        expect(sent.body.optionId).toBe(c.expectId);
        expect(sent.body.text).toBeUndefined();
      },
    );

    it.each(cases.filter((c) => c.text !== undefined))(
      '[when]:a $kind question is answered, [then]:sends the chosen option with the text',
      async (c) => {
        api.ask(makeQuestion(c.kind, c.options, c.extra));
        await openSignedIn();
        await page.getByLabel('직접 입력').fill(c.text!);

        await page.getByRole('button', { name: new RegExp(c.press) }).click();

        await pw(page.locator('.card.closed')).toContainText(c.press);
        const sent = api.calls('POST', /\/answer$/)[0]!;
        expect(sent.path).toBe('/conversations/conv-1/questions/q-1/answer');
        expect(sent.body.optionId).toBe(c.expectId);
        expect(sent.body.text).toBe(c.text);
      },
    );

    describe('with a link', () => {
      const fillLogin = (): void => {
        api.ask(
          makeQuestion(
            'fill_login',
            [
              { id: 'submitted', label: '입력했어요' },
              { id: 'another_way', label: '다른 방법으로 할게요' },
              { id: 'cancel', label: '그만할래요' },
            ],
            { hasLink: true },
          ),
        );
      };

      const useLiveView = (): void => {
        api.ask(
          makeQuestion(
            'use_live_view',
            [
              { id: 'done', label: '다 했어요' },
              { id: 'cancel', label: '그만할래요' },
            ],
            { hasLink: true },
          ),
        );
      };

      it('[when]:a fill_login question is shown, [then]:no link is fetched yet', async () => {
        fillLogin();

        await openSignedIn();
        await page.getByRole('button', { name: /입력했어요/ }).waitFor();

        expect(api.calls('GET', /\/link$/)).toHaveLength(0);
      });

      it('[when]:the login window button is pressed, [then]:fetches the link once and opens a new tab without an opener', async () => {
        fillLogin();
        await openSignedIn();
        await page.getByRole('button', { name: /입력했어요/ }).waitFor();

        const [popup] = await Promise.all([
          context.waitForEvent('page'),
          page.getByRole('button', { name: '로그인 창 열기' }).click(),
        ]);
        await popup.waitForURL(`${api.linkUrl}`);

        expect(api.calls('GET', /\/link$/)).toHaveLength(1);
        expect(await popup.evaluate(() => window.opener)).toBeNull();
      });

      it('[when]:the submitted button is pressed, [then]:the submitted option is sent', async () => {
        fillLogin();
        await openSignedIn();

        await page.getByRole('button', { name: /입력했어요/ }).click();

        await pw(page.locator('.card.closed')).toContainText('입력했어요');
        expect(api.calls('POST', /\/answer$/).at(0)?.body.optionId).toBe('submitted');
      });

      it('[when]:a use_live_view question is shown, [then]:no frame is loaded and no link is fetched', async () => {
        useLiveView();

        await openSignedIn();
        await page.getByRole('button', { name: '화면 열기' }).waitFor();

        expect(api.calls('GET', /\/link$/)).toHaveLength(0);
        expect(await page.locator('iframe').count()).toBe(0);
      });

      it('[when]:the open screen button is pressed, [then]:loads the frame and it takes input', async () => {
        useLiveView();
        await openSignedIn();

        await page.getByRole('button', { name: '화면 열기' }).click();

        const frame = page.locator('iframe');
        await pw(frame).toHaveAttribute('allow', 'autoplay; clipboard-read; clipboard-write');
        await pw(frame).toHaveAttribute('src', api.linkUrl);
        await page.frameLocator('iframe').locator('#kernel-input').fill('typed');
        expect((await frame.boundingBox())!.height).toBeGreaterThan(400);
      });

      it('[when]:the done button is pressed, [then]:the frame is removed and the done option is sent', async () => {
        useLiveView();
        await openSignedIn();
        await page.getByRole('button', { name: '화면 열기' }).click();
        await pw(page.locator('iframe')).toHaveAttribute('src', api.linkUrl);

        await page.getByRole('button', { name: '다 했어요' }).click();

        await pw(page.locator('.card.closed')).toContainText('다 했어요');
        expect(await page.locator('iframe').count()).toBe(0);
        expect(api.calls('POST', /\/answer$/).at(0)?.body.optionId).toBe('done');
      });
    });
  });

  describe('main input', () => {
    const askUser = (options: Option[] = [{ id: 'text', label: '직접 입력하기' }]): void =>
      api.ask(makeQuestion('ask_user', options, { allowsText: true }));
    const typeAndSend = async (text: string): Promise<void> => {
      await page.getByLabel('메시지').fill(text);
      await page.getByRole('button', { name: '보내기' }).click();
    };

    it.each([
      {
        name: 'listed options and the text option',
        options: [
          { id: 'option_1', label: '첫째' },
          { id: 'text', label: '직접 입력하기' },
        ],
      },
      { name: 'only the text option', options: [{ id: 'text', label: '직접 입력하기' }] },
    ])('[when]:an ask_user question with $name is open, [then]:the main input answers it with its text', async (c) => {
      askUser(c.options);
      await openSignedIn();
      await page.getByRole('button', { name: /직접 입력하기/ }).waitFor();

      await typeAndSend('서울이에요');

      await pw(page.locator('.card.closed')).toBeVisible();
      const sent = api.calls('POST', /\/answer$/);
      expect(sent).toHaveLength(1);
      expect(sent[0]!.body).toEqual({ optionId: 'text', text: '서울이에요' });
      expect(api.calls('POST', /\/messages$/)).toHaveLength(0);
    });

    it('[when]:an ask_user question is answered from the main input, [then]:the text is a user bubble right after the closed card', async () => {
      askUser();
      await openSignedIn();

      await typeAndSend('서울이에요');

      await pw(page.locator('.card.closed + .bubble.user')).toHaveText('서울이에요');
      expect(await page.getByLabel('메시지').inputValue()).toBe('');
    });

    it.each([
      { kind: 'approve_action', options: [{ id: 'approve', label: '허용' }], extra: {} },
      { kind: 'confirm_site', options: [{ id: 'yes', label: '맞아요' }], extra: { allowsText: true } },
      { kind: 'login_method', options: [{ id: 'password', label: '비밀번호로 로그인' }], extra: {} },
      { kind: 'fill_login', options: [{ id: 'submitted', label: '입력했어요' }], extra: { hasLink: true } },
      { kind: 'save_login', options: [{ id: 'keep', label: '기억해 둘게요' }], extra: {} },
      { kind: 'use_live_view', options: [{ id: 'done', label: '다 했어요' }], extra: { hasLink: true } },
    ])(
      '[when]:a $kind question is open, [then]:the input and the send button are disabled and the card hint shows',
      async (c) => {
        api.ask(makeQuestion(c.kind, c.options, c.extra));
        await openSignedIn();
        await page.locator('.card.open').waitFor();

        await pw(page.getByText('위 카드에서 골라 주세요.')).toBeVisible();
        await pw(page.getByLabel('메시지')).toBeDisabled();
        await pw(page.getByRole('button', { name: '보내기' })).toBeDisabled();
        expect(api.calls('POST', /\/(answer|messages)$/)).toHaveLength(0);
      },
    );

    it('[when]:a run is active with no open question, [then]:the input and the send button are disabled and the working hint shows', async () => {
      api.push('user_message', { text: '조회해줘' });
      api.push('run_started', { runId: 'run-1' });
      api.activeRunId = 'run-1';
      await openSignedIn();
      await pw(page.getByRole('button', { name: '중단' })).toBeVisible();

      await pw(page.getByText('작업 중이에요. 멈추려면 중단을 누르세요.')).toBeVisible();
      await pw(page.getByLabel('메시지')).toBeDisabled();
      await pw(page.getByLabel('메시지')).toHaveAttribute('placeholder', '작업이 끝나면 보낼 수 있어요');
      await pw(page.getByRole('button', { name: '보내기' })).toBeDisabled();
    });

    it('[when]:the run ends, [then]:the input is enabled again and sends a message', async () => {
      api.push('user_message', { text: '조회해줘' });
      api.push('run_started', { runId: 'run-1' });
      api.activeRunId = 'run-1';
      await openSignedIn();
      await pw(page.getByLabel('메시지')).toBeDisabled();

      api.push('run_ended', { runId: 'run-1', status: 'completed', answer: '끝났어요' });
      api.activeRunId = null;

      await pw(page.getByLabel('메시지')).toBeEnabled();
      await typeAndSend('다음 요청');
      await pw.poll(() => api.calls('POST', /\/messages$/).length).toBe(1);
    });

    it('[when]:Enter is pressed with an open ask_user question, [then]:the answer is sent', async () => {
      askUser();
      await openSignedIn();
      await page.locator('.card.open').waitFor();

      await page.getByLabel('메시지').fill('서울');
      await page.getByLabel('메시지').press('Enter');

      await pw(page.locator('.card.closed + .bubble.user')).toHaveText('서울');
      expect(api.calls('POST', /\/answer$/).at(0)?.body).toEqual({ optionId: 'text', text: '서울' });
    });

    it.each([
      { status: 410, code: 'QUESTION_EXPIRED' },
      { status: 404, code: 'NOT_FOUND' },
      { status: 409, code: 'QUESTION_ALREADY_ANSWERED' },
    ])('[when]:the main-input answer is refused with $code, [then]:the same text is sent as a message', async (c) => {
      askUser();
      await openSignedIn();
      await page.locator('.card.open').waitFor();
      api.refuseAnswer = c;

      await typeAndSend('서울이에요');

      await expect.poll(() => api.calls('POST', /\/messages$/).length).toBe(1);
      expect(api.calls('POST', /\/messages$/).at(0)?.body.text).toBe('서울이에요');
      await pw(page.locator('.bubble.user')).toHaveText('서울이에요');
    });

    it('[when]:the main-input answer is refused with another code, [then]:the text stays and no message is sent', async () => {
      askUser();
      await openSignedIn();
      await page.locator('.card.open').waitFor();
      api.refuseAnswer = { status: 400, code: 'INVALID_ANSWER' };

      await typeAndSend('서울이에요');

      await pw(page.getByRole('alert')).toContainText('refused');
      expect(await page.getByLabel('메시지').inputValue()).toBe('서울이에요');
      expect(api.calls('POST', /\/messages$/)).toHaveLength(0);
    });

    it('[when]:an ask_user question is open then answered, [then]:the placeholder follows the input mode', async () => {
      askUser();
      await openSignedIn();
      const input = page.getByLabel('메시지');
      await pw(input).toHaveAttribute('placeholder', '위 질문에 답을 적어 주세요');

      await typeAndSend('서울이에요');

      await pw(input).toHaveAttribute('placeholder', '작업이 끝나면 보낼 수 있어요');
    });

    it('[when]:the text option of an ask_user card is pressed, [then]:nothing is sent and the main input has focus', async () => {
      askUser();
      await openSignedIn();

      await page.getByRole('button', { name: /직접 입력하기/ }).click();

      await pw(page.getByLabel('메시지')).toBeFocused();
      expect(api.calls('POST', /\/(answer|messages)$/)).toHaveLength(0);
    });

    it('[when]:an ask_user card is open, [then]:the card has no text field of its own', async () => {
      askUser();
      await openSignedIn();
      await page.locator('.card.open').waitFor();

      expect(await page.locator('.card.open input[type="text"]').count()).toBe(0);
    });

    it.each([
      { status: 410, code: 'QUESTION_EXPIRED' },
      { status: 409, code: 'QUESTION_ALREADY_ANSWERED' },
    ])(
      '[when]:a card answer is refused with $code and the run has ended, [then]:the input is back in send mode',
      async (c) => {
        api.push('user_message', { text: '조회해줘' });
        api.push('run_started', { runId: 'run-1' });
        api.ask(makeQuestion('approve_action', [{ id: 'approve', label: '허용' }]));
        await openSignedIn();
        await page.locator('.card.open').waitFor();
        api.refuseAnswer = c;
        api.activeRunId = null;
        api.push('question_closed', { questionId: 'q-1', status: 'expired' });

        await page.getByRole('button', { name: /허용/ }).click();
        await pw(page.getByRole('alert')).toBeVisible();
        await pw(page.getByLabel('메시지')).toBeEnabled();
        expect(await page.getByText('작업 중이에요. 멈추려면 중단을 누르세요.').count()).toBe(0);
        await typeAndSend('다음 질문');

        await expect.poll(() => api.calls('POST', /\/messages$/).length).toBe(1);
      },
    );

    it('[when]:a card answer is refused and the run is gone with the question never closed, [then]:the input is back in send mode', async () => {
      api.push('user_message', { text: '조회해줘' });
      api.push('run_started', { runId: 'run-1' });
      api.ask(makeQuestion('approve_action', [{ id: 'approve', label: '허용' }]));
      await openSignedIn();
      await page.locator('.card.open').waitFor();
      api.refuseAnswer = { status: 410, code: 'QUESTION_EXPIRED' };
      api.activeRunId = null;

      await page.getByRole('button', { name: /허용/ }).click();
      await pw(page.getByRole('alert')).toBeVisible();
      await typeAndSend('다음 질문');

      await expect.poll(() => api.calls('POST', /\/messages$/).length).toBe(1);
    });

    const switchChatDuringSync = async (): Promise<() => void> => {
      api.push('user_message', { text: '조회해줘' });
      api.push('run_started', { runId: 'run-1' });
      askUser([
        { id: 'yes', label: '네' },
        { id: 'text', label: '직접 입력하기' },
      ]);
      api.pushOther('user_message', { text: '다른 대화' });
      await openSignedIn();
      await page.locator('.card.open').waitFor();
      let release!: () => void;
      api.holdNextConversation = new Promise<void>((resolve) => {
        release = resolve;
      });
      api.refuseAnswer = { status: 410, code: 'QUESTION_EXPIRED' };
      api.onMessage = () => ({
        status: 409,
        body: { code: 'RUN_IN_PROGRESS', message: 'busy', activeConversationId: 'conv-other', activeRunId: 'run-2' },
      });
      await page.getByRole('button', { name: /네/ }).click();
      await expect.poll(() => api.heldConversations).toBe(1);
      await typeAndSend('서울이에요');
      await page.getByRole('button', { name: '그 대화로 이동' }).click();
      await pw(page.locator('.bubble.user')).toHaveText('다른 대화');
      await pw(page.getByRole('button', { name: '중단' })).toBeVisible();

      api.activeRunId = null;
      return release;
    };

    it('[when]:a card answer is refused and the chat switches before the conversation reply arrives, [then]:the reply leaves the new chat polling', async () => {
      const release = await switchChatDuringSync();
      release();
      await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 500)));

      await pw(page.getByRole('button', { name: '중단' })).toBeVisible();
    }, 15_000);

    it('[when]:a card answer is refused and the chat switches before the conversation reply arrives, [then]:the new chat shows no notice', async () => {
      const release = await switchChatDuringSync();
      release();
      await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 500)));

      await pw(page.getByRole('alert')).toBeHidden();
    }, 15_000);

    it('[when]:a card answer is refused and the conversation cannot be loaded, [then]:the notice says the server is unreachable', async () => {
      api.ask(makeQuestion('approve_action', [{ id: 'approve', label: '허용' }]));
      await openSignedIn();
      await page.locator('.card.open').waitFor();
      api.refuseAnswer = { status: 410, code: 'QUESTION_EXPIRED' };
      api.failConversation = true;

      await page.getByRole('button', { name: /허용/ }).click();

      await pw(page.getByRole('alert')).toContainText('서버에 연결할 수 없어요');
    });

    it('[when]:a question never closes and the run ends, [then]:the input sends a message', async () => {
      api.push('user_message', { text: '조회해줘' });
      api.push('run_started', { runId: 'run-1' });
      api.ask(makeQuestion('approve_action', [{ id: 'approve', label: '허용' }]));
      await openSignedIn();
      await page.locator('.card.open').waitFor();

      api.push('run_ended', { runId: 'run-1', status: 'completed', answer: '끝' });
      api.activeRunId = null;
      await pw(page.locator('.bubble.agent')).toHaveText('끝', { timeout: 4000 });
      await typeAndSend('다음 질문');

      await expect.poll(() => api.calls('POST', /\/messages$/).length).toBe(1);
    });

    it('[when]:a live view never closes and the run ends, [then]:the input sends a message', async () => {
      api.push('run_started', { runId: 'run-1' });
      api.ask(makeQuestion('use_live_view', [{ id: 'done', label: '다 했어요' }], { hasLink: true }));
      await openSignedIn();
      await page.getByRole('button', { name: '화면 열기' }).click();
      await page.locator('iframe').waitFor();

      api.push('run_ended', { runId: 'run-1', status: 'completed', answer: '끝' });
      api.activeRunId = null;
      await pw(page.getByLabel('메시지')).toBeEnabled({ timeout: 4000 });
      await typeAndSend('다음 질문');

      await expect.poll(() => api.calls('POST', /\/messages$/).length).toBe(1);
    });

    it('[when]:the page reloads after a question that never closed and a run that ended, [then]:the input sends a message', async () => {
      api.push('user_message', { text: '조회해줘' });
      api.push('run_started', { runId: 'run-1' });
      api.ask(makeQuestion('approve_action', [{ id: 'approve', label: '허용' }]));
      api.push('run_ended', { runId: 'run-1', status: 'completed', answer: '끝' });
      api.activeRunId = null;
      await openSignedIn();
      await pw(page.locator('.bubble.agent')).toHaveText('끝');

      await page.reload();
      await pw(page.locator('.bubble.agent')).toHaveText('끝');
      await typeAndSend('다음 질문');

      await expect.poll(() => api.calls('POST', /\/messages$/).length).toBe(1);
    });

    it('[when]:the page reloads with an open ask_user question, [then]:the input is in answer mode', async () => {
      askUser();
      await openSignedIn();
      await page.locator('.card.open').waitFor();

      await page.reload();
      await page.locator('.card.open').waitFor();

      await pw(page.getByLabel('메시지')).toHaveAttribute('placeholder', '위 질문에 답을 적어 주세요');
    });

    it('[when]:the page reloads after a text answer, [then]:the answer still shows as a user bubble after the closed card', async () => {
      askUser();
      await openSignedIn();
      await typeAndSend('서울이에요');
      await pw(page.locator('.card.closed + .bubble.user')).toHaveText('서울이에요');

      await page.reload();

      await pw(page.locator('.card.closed + .bubble.user')).toHaveText('서울이에요');
    });
  });

  describe('working line', () => {
    const lastItem = (): ReturnType<Page['locator']> => page.locator('#chat > :last-child');

    it('[when]:a message is sent, [then]:the working line is the last item', async () => {
      await openSignedIn(false);

      await page.getByLabel('메시지').fill('조회해줘');
      await page.getByRole('button', { name: '보내기' }).click();

      await pw(lastItem()).toHaveText('작업 중…');
      await pw(lastItem()).toHaveAttribute('role', 'status');
    });

    it('[when]:a step arrives, [then]:the working line shows its text and stays last', async () => {
      await openSignedIn(false);
      await page.getByLabel('메시지').fill('조회해줘');
      await page.getByRole('button', { name: '보내기' }).click();
      await pw(lastItem()).toHaveText('작업 중…');

      api.push('step', { runId: 'run-1', text: '사이트를 여는 중' });

      await pw(lastItem()).toHaveText('사이트를 여는 중', { timeout: 4000 });
      await pw(lastItem()).toHaveAttribute('role', 'status');
    });

    it('[when]:a question is asked, [then]:the working line is gone', async () => {
      await openSignedIn(false);
      await page.getByLabel('메시지').fill('조회해줘');
      await page.getByRole('button', { name: '보내기' }).click();
      await pw(lastItem()).toHaveText('작업 중…');

      api.ask(makeQuestion('approve_action', [{ id: 'approve', label: '허용' }]));

      await page.locator('.card.open').waitFor({ timeout: 4000 });
      expect(await page.locator('#chat [role="status"]').count()).toBe(0);
    });

    it('[when]:the question is answered while the run goes on, [then]:the working line returns', async () => {
      api.push('user_message', { text: '조회해줘' });
      api.push('run_started', { runId: 'run-1' });
      api.ask(makeQuestion('approve_action', [{ id: 'approve', label: '허용' }]));
      await openSignedIn();
      await page.locator('.card.open').waitFor();

      await page.getByRole('button', { name: /허용/ }).click();

      await pw(lastItem()).toHaveText('작업 중…');
    });

    it('[when]:the run ends, [then]:the working line is gone', async () => {
      await openSignedIn(false);
      await page.getByLabel('메시지').fill('조회해줘');
      await page.getByRole('button', { name: '보내기' }).click();
      await pw(lastItem()).toHaveText('작업 중…');

      api.push('run_ended', { runId: 'run-1', status: 'completed', answer: '끝' });
      api.activeRunId = null;

      await pw(page.locator('.bubble.agent')).toHaveText('끝', { timeout: 4000 });
      expect(await page.locator('#chat [role="status"]').count()).toBe(0);
    });

    it('[when]:the page reloads in the middle of a run, [then]:the working line shows', async () => {
      api.push('user_message', { text: '조회해줘' });
      api.push('run_started', { runId: 'run-1' });
      api.activeRunId = 'run-1';

      await openSignedIn();

      await pw(lastItem()).toHaveText('작업 중…');
    });
  });

  describe('agent answer', () => {
    const openWithAnswer = async (answer: string): Promise<ReturnType<Page['locator']>> => {
      api.push('run_ended', { runId: 'run-1', status: 'completed', answer });
      await openSignedIn();
      const bubble = page.locator('.bubble.agent');
      await bubble.waitFor();
      return bubble;
    };

    it('[when]:the answer has markdown, [then]:it shows as formatted text', async () => {
      const bubble = await openWithAnswer(
        '매출은 **10만원(부가세 포함)**이에요\n\n- 아메리카노\n- 라떼\n\n`B-1`\n\n|채널|수|\n|-|-|\n|배민|3|',
      );

      await pw(bubble.locator('strong')).toHaveText('10만원(부가세 포함)');
      await pw(bubble.locator('li')).toHaveText(['아메리카노', '라떼']);
      await pw(bubble.locator('code')).toHaveText('B-1');
      await pw(bubble.locator('td')).toHaveText(['배민', '3']);
    });

    it('[when]:the answer has a web link, [then]:it opens in a new tab without an opener', async () => {
      const bubble = await openWithAnswer('[사장님 사이트](https://example.com/a)에서 봤어요');

      const link = bubble.getByRole('link', { name: '사장님 사이트' });
      await pw(link).toHaveAttribute('href', 'https://example.com/a');
      await pw(link).toHaveAttribute('target', '_blank');
      await pw(link).toHaveAttribute('rel', 'noopener noreferrer');
    });

    it.each(['javascript:alert(1)', 'data:text/html,x', '/me', 'mailto:a@example.com'])(
      '[when]:the answer links to %s, [then]:the text shows without a link',
      async (url) => {
        const bubble = await openWithAnswer(`[여기](${url})를 보세요`);

        await pw(bubble).toHaveText('여기를 보세요');
        expect(await bubble.locator('a').count()).toBe(0);
      },
    );

    it.each([
      '평일은 10~20시, 주말은 11~18시예요',
      '홍*동, 김*수 고객님 주문이에요',
      '김**님, 이**님 주문이에요',
      '010-****-1234, 010-****-5678 두 번호예요',
    ])('[when]:the answer has ranges or masked text (%s), [then]:it shows as written', async (answer) => {
      const bubble = await openWithAnswer(answer);

      await pw(bubble).toHaveText(answer);
      expect(await bubble.locator('del, em, strong').count()).toBe(0);
    });

    it.each([
      { answer: 'https://example.com/orders에서 확인하세요', href: 'https://example.com/orders' },
      { answer: 'https://example.com에서 확인하세요', href: 'https://example.com' },
      { answer: '주소는 https://example.com/a?b=1(주문)이에요', href: 'https://example.com/a?b=1' },
    ])('[when]:a bare address has Korean right after it ($answer), [then]:only the address is linked', async (c) => {
      const bubble = await openWithAnswer(c.answer);

      await pw(bubble).toHaveText(c.answer);
      await pw(bubble.locator('a')).toHaveText(c.href);
      await pw(bubble.locator('a')).toHaveAttribute('href', c.href);
    });

    it('[when]:the answer has HTML and an image, [then]:the HTML shows as text and no image loads', async () => {
      const bubble = await openWithAnswer('<b onclick="x()">굵게</b> ![그림](https://example.com/a.png)');

      await pw(bubble).toHaveText('<b onclick="x()">굵게</b> 그림');
      expect(await bubble.locator('b, img').count()).toBe(0);
    });
  });

  describe('reading and typing comfort', () => {
    const fillLog = (): void => {
      Array.from({ length: 30 }, (_, i) => api.push('user_message', { text: `메시지 ${i}` }));
    };
    const distanceToBottom = (): Promise<number> =>
      page.locator('#chat').evaluate((log) => log.scrollHeight - log.scrollTop - log.clientHeight);

    it('[when]:the log is scrolled up, [then]:the jump button goes back to the newest item and disappears', async () => {
      fillLog();
      await openSignedIn();
      await page.locator('.bubble.user').last().waitFor();
      const jump = page.getByRole('button', { name: '맨 아래로' });
      expect(await jump.count()).toBe(0);

      await page.locator('#chat').evaluate((log) => log.scrollTo(0, 0));
      await jump.click();

      expect(await distanceToBottom()).toBeLessThan(2);
      await pw(jump).toHaveCount(0);
    });

    it('[when]:text has many lines, [then]:the message box grows up to a limit and the newest item stays in view', async () => {
      fillLog();
      await openSignedIn();
      await page.locator('.bubble.user').last().waitFor();
      const input = page.getByLabel('메시지');
      const height = async (): Promise<number> => (await input.boundingBox())!.height;
      const oneLine = await height();

      await input.fill('첫 줄\n둘째 줄\n셋째 줄');
      const threeLines = await height();
      await input.fill('줄\n'.repeat(60));

      expect(threeLines).toBeGreaterThan(oneLine + 40);
      expect(await height()).toBeLessThanOrEqual(240);
      await pw.poll(distanceToBottom).toBeLessThan(2);
    });

    it('[when]:the run ends and nothing has focus, [then]:the message box gets focus', async () => {
      await openSignedIn(false);
      await page.getByLabel('메시지').fill('조회해줘');
      await page.getByLabel('메시지').press('Enter');
      await pw(page.getByLabel('메시지')).toBeDisabled();

      api.push('run_ended', { runId: 'run-1', status: 'completed', answer: '끝' });
      api.activeRunId = null;

      await pw(page.getByLabel('메시지')).toBeFocused();
    });

    it('[when]:the run ends while another control has focus, [then]:that control keeps it', async () => {
      await openSignedIn(false);
      await page.getByLabel('메시지').fill('조회해줘');
      await page.getByLabel('메시지').press('Enter');
      await pw(page.getByLabel('메시지')).toBeDisabled();
      const settings = page.getByRole('button', { name: '설정' });
      await settings.focus();

      api.push('run_ended', { runId: 'run-1', status: 'completed', answer: '끝' });
      api.activeRunId = null;

      await pw(page.getByLabel('메시지')).toBeEnabled();
      await pw(settings).toBeFocused();
    });

    it('[when]:a card option is pressed, [then]:only that option shows a loading mark until the answer is sent', async () => {
      api.answerDelayMs = 600;
      api.ask(
        makeQuestion('approve_action', [
          { id: 'approve', label: '허용' },
          { id: 'reject', label: '거절' },
        ]),
      );
      await openSignedIn();

      await page.getByRole('button', { name: '거절' }).click();

      await pw(page.getByRole('button', { name: '거절' }).locator('.spinner')).toBeVisible();
      expect(await page.locator('.card.open .spinner').count()).toBe(1);
    });

    it('[when]:a step repeats as the working line, [then]:its text is visible once', async () => {
      api.push('run_started', { runId: 'run-1' });
      api.push('step', { runId: 'run-1', text: '첫 단계' });
      api.push('step', { runId: 'run-1', text: '둘째 단계' });
      api.activeRunId = 'run-1';
      await openSignedIn();

      await pw(page.getByText('첫 단계').filter({ visible: true })).toHaveCount(1);
      await pw(page.getByText('둘째 단계').filter({ visible: true })).toHaveCount(1);
    });

    it.each([390, 1440])(
      '[when]:a live view is open at %ipx wide, [then]:the page does not scroll sideways',
      async (width) => {
        await page.setViewportSize({ width, height: 900 });
        api.ask(makeQuestion('use_live_view', [{ id: 'done', label: '다 했어요' }], { hasLink: true }));
        await openSignedIn();

        await page.getByRole('button', { name: '화면 열기' }).click();
        await page.locator('iframe').waitFor();

        const overflow = await page.evaluate(() => {
          const log = document.querySelector('#chat')!;
          return [document.documentElement.scrollWidth - window.innerWidth, log.scrollWidth - log.clientWidth];
        });
        expect(overflow).toEqual([0, 0]);
      },
    );

    it('[when]:reduced motion is asked for, [then]:the working line does not move', async () => {
      await page.emulateMedia({ reducedMotion: 'reduce' });
      api.push('run_started', { runId: 'run-1' });
      api.activeRunId = 'run-1';
      await openSignedIn();

      const line = page.locator('.working-line');
      await line.waitFor();

      expect(await line.evaluate((el) => getComputedStyle(el, '::before').animationName)).toBe('none');
    });
  });

  describe('settings', () => {
    it('[when]:allow_all is chosen, [then]:warns and sends nothing yet', async () => {
      await openSignedIn();
      await page.getByText('설정').click();

      await page.getByLabel('권한').selectOption('allow_all');

      await pw(
        page.getByText('결제와 삭제도 묻지 않고 진행합니다. 속임수가 있는 페이지를 만나면 위험할 수 있어요.'),
      ).toBeVisible();
      expect(api.calls('PUT', /permission/)).toHaveLength(0);
    });

    it('[when]:allow_all is confirmed, [then]:saves the level once', async () => {
      await openSignedIn();
      await page.getByText('설정').click();
      await page.getByLabel('권한').selectOption('allow_all');

      await page.getByRole('button', { name: '그래도 진행' }).click();

      await expect.poll(() => api.calls('PUT', /permission/).length).toBe(1);
      expect(api.calls('PUT', /permission/)[0]!.body).toEqual({ level: 'allow_all' });
    });

    it('[when]:a stricter level is chosen, [then]:saves at once without a warning', async () => {
      await openSignedIn();
      await page.getByText('설정').click();

      await page.getByLabel('권한').selectOption('ask_every_time');

      await expect.poll(() => api.calls('PUT', /permission/).length).toBe(1);
      expect(await page.getByText('속임수가 있는 페이지').count()).toBe(0);
    });

    it('[when]:the settings are open, [then]:says site sessions stay valid', async () => {
      await openSignedIn();

      await page.getByText('설정').click();

      await pw(page.getByText('각 사이트에 로그인된 세션은 그대로 유효해요')).toBeVisible();
    });

    it('[when]:the delete button is pressed, [then]:nothing is deleted before the confirmation', async () => {
      await openSignedIn();
      await page.getByText('설정').click();

      await page.getByRole('button', { name: '저장된 로그인 삭제' }).click();

      await pw(page.getByRole('button', { name: '삭제하기' })).toBeVisible();
      expect(api.calls('DELETE', /logins/)).toHaveLength(0);
    });

    it('[when]:the deletion is confirmed, [then]:the saved logins are deleted once', async () => {
      await openSignedIn();
      await page.getByText('설정').click();
      await page.getByRole('button', { name: '저장된 로그인 삭제' }).click();

      await page.getByRole('button', { name: '삭제하기' }).click();

      await expect.poll(() => api.calls('DELETE', /logins/).length).toBe(1);
    });

    it('[when]:the saved logins are deleted, [then]:a success notice shows and can be closed', async () => {
      await openSignedIn();
      await page.getByText('설정').click();
      await page.getByRole('button', { name: '저장된 로그인 삭제' }).click();
      await page.getByRole('button', { name: '삭제하기' }).click();

      const notice = page.locator('.notice.success');
      await pw(notice).toContainText('저장된 로그인 정보를 지웠어요');
      expect(await page.getByRole('alert').count()).toBe(0);
      await page.getByRole('button', { name: '알림 닫기' }).click();

      await pw(notice).toHaveCount(0);
    });
  });
});
