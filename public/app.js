class ChatPage {
  static #KEY_STORAGE = 'accessKey';
  static #CONVERSATION_STORAGE = 'conversationId';
  static #Unauthorized = class Unauthorized extends Error {};
  static #WORKING_TEXT = '작업 중…';
  static #MODES = {
    send: { placeholder: '무엇을 도와드릴까요?', hint: '' },
    answer: { placeholder: '위 질문에 답을 적어 주세요', hint: '' },
    card: { placeholder: '무엇을 도와드릴까요?', hint: '위 카드에서 골라 주세요.' },
    working: { placeholder: '무엇을 도와드릴까요?', hint: '작업 중이에요. 멈추려면 중단을 누르세요.' },
  };

  #els;
  #state = {
    key: null,
    conversationId: null,
    lastSeq: 0,
    running: false,
    runId: null,
    timer: null,
    inflight: null,
    chatAbort: new AbortController(),
    sending: false,
    permissionLevel: null,
    cards: new Map(),
    openQuestionId: null,
    working: null,
    workingText: ChatPage.#WORKING_TEXT,
  };

  constructor() {
    const byId = (id) => document.getElementById(id);
    this.#els = {
      keyView: byId('key-view'),
      keyForm: byId('key-form'),
      keyInput: byId('key-input'),
      keyError: byId('key-error'),
      appView: byId('app-view'),
      who: byId('who'),
      cancelRun: byId('cancel-run'),
      permission: byId('permission'),
      warning: byId('allow-all-warning'),
      warningText: byId('allow-all-text'),
      warningConfirm: byId('allow-all-confirm'),
      warningCancel: byId('allow-all-cancel'),
      deleteLogins: byId('delete-logins'),
      deleteConfirm: byId('delete-confirm'),
      deleteYes: byId('delete-yes'),
      deleteNo: byId('delete-no'),
      notice: byId('notice'),
      noticeText: byId('notice-text'),
      noticeAction: byId('notice-action'),
      connection: byId('connection'),
      chat: byId('chat'),
      composer: byId('composer'),
      message: byId('message'),
      hint: byId('composer-hint'),
      send: byId('send'),
    };
    this.#bindEvents();
  }

  start() {
    const savedKey = sessionStorage.getItem(ChatPage.#KEY_STORAGE);
    if (savedKey) {
      void this.#tryKey(savedKey, true);
    } else {
      this.#showKeyForm('');
    }
  }

  #bindEvents() {
    const els = this.#els;

    els.keyForm.addEventListener('submit', (event) => {
      event.preventDefault();
      const key = els.keyInput.value.trim();
      if (key) {
        void this.#tryKey(key, false);
      }
    });

    els.composer.addEventListener('submit', (event) => {
      event.preventDefault();
      void this.#sendMessage();
    });

    els.message.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
        event.preventDefault();
        void this.#sendMessage();
      }
    });

    els.cancelRun.addEventListener('click', () => void this.#cancelRun());

    els.permission.addEventListener('change', () => {
      const allowAllWarning = '결제와 삭제도 묻지 않고 진행합니다. 속임수가 있는 페이지를 만나면 위험할 수 있어요.';
      const level = els.permission.value;
      if (level === 'allow_all') {
        els.permission.value = this.#state.permissionLevel;
        this.#showWarning(allowAllWarning);
        return;
      }
      this.#showWarning('');
      void this.#savePermission(level);
    });

    els.warningConfirm.addEventListener('click', () => {
      this.#showWarning('');
      els.permission.value = 'allow_all';
      void this.#savePermission('allow_all');
    });

    els.warningCancel.addEventListener('click', () => this.#showWarning(''));

    els.deleteLogins.addEventListener('click', () => {
      els.deleteConfirm.hidden = false;
    });
    els.deleteNo.addEventListener('click', () => {
      els.deleteConfirm.hidden = true;
    });
    els.deleteYes.addEventListener('click', () => void this.#deleteLogins());
  }

  #make(tag, className, text) {
    const node = document.createElement(tag);
    if (className) {
      node.className = className;
    }
    if (text !== undefined) {
      node.textContent = text;
    }
    return node;
  }

  #newId() {
    if (window.crypto && typeof window.crypto.randomUUID === 'function') {
      return window.crypto.randomUUID();
    }
    return `m-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  }

  async #request(method, path, body, signal) {
    const timeoutMs = 15000;
    const headers = { Authorization: `Bearer ${this.#state.key}` };
    if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
    }

    const signals = [AbortSignal.timeout(timeoutMs)];
    if (signal) {
      signals.push(signal);
    }

    const response = await fetch(path, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      cache: 'no-store',
      signal: AbortSignal.any(signals),
    });

    const isJson = (response.headers.get('content-type') || '').includes('application/json');
    const data = isJson ? await response.json().catch(() => null) : null;
    return { status: response.status, ok: response.ok, data, response };
  }

  async #call(method, path, body, signal) {
    const result = await this.#request(method, path, body, signal);
    if (result.status === 401) {
      this.#signOut('접근 키가 올바르지 않아요');
      throw new ChatPage.#Unauthorized();
    }
    return result;
  }

  #showNotice(text, action) {
    const els = this.#els;
    els.noticeText.textContent = text;
    els.noticeAction.hidden = !action;
    els.noticeAction.onclick = action ? action.run : null;
    if (action) {
      els.noticeAction.textContent = action.label;
    }
    els.notice.hidden = false;
  }

  #hideNotice() {
    this.#els.notice.hidden = true;
    this.#els.noticeText.textContent = '';
  }

  #showConnection(text) {
    this.#els.connection.textContent = text || '';
    this.#els.connection.hidden = !text;
  }

  #errorText(result, fallback) {
    return result.data && result.data.message ? result.data.message : fallback;
  }

  #stopPolling() {
    const state = this.#state;
    state.running = false;
    if (state.timer) {
      clearTimeout(state.timer);
    }
    state.timer = null;
    this.#els.cancelRun.hidden = true;
  }

  #resetChat() {
    const state = this.#state;
    this.#stopPolling();
    state.chatAbort.abort();
    state.chatAbort = new AbortController();
    state.inflight = null;
    state.lastSeq = 0;
    state.runId = null;
    state.cards.clear();
    state.openQuestionId = null;
    state.working = null;
    state.workingText = ChatPage.#WORKING_TEXT;
    this.#els.chat.replaceChildren();
    this.#syncView();
  }

  #showKeyForm(error) {
    const els = this.#els;
    els.appView.hidden = true;
    els.keyView.hidden = false;
    els.keyError.textContent = error || '';
    els.keyError.hidden = !error;
    els.keyInput.value = '';
    els.keyInput.focus();
  }

  #signOut(error) {
    this.#resetChat();
    sessionStorage.removeItem(ChatPage.#KEY_STORAGE);
    sessionStorage.removeItem(ChatPage.#CONVERSATION_STORAGE);
    this.#state.key = null;
    this.#state.conversationId = null;
    this.#showKeyForm(error);
  }

  #nearBottom() {
    const chat = this.#els.chat;
    return chat.scrollHeight - chat.scrollTop - chat.clientHeight < 80;
  }

  #appendToChat(node) {
    const chat = this.#els.chat;
    const stick = this.#nearBottom();
    const placeholder = chat.querySelector('.empty, .loading');
    if (placeholder) {
      placeholder.remove();
    }
    chat.append(node);
    if (stick) {
      chat.scrollTop = chat.scrollHeight;
    }
  }

  #composerMode() {
    const { openQuestionId, cards, running } = this.#state;
    if (openQuestionId !== null) {
      return cards.get(openQuestionId).question.kind === 'ask_user' ? 'answer' : 'card';
    }
    return running ? 'working' : 'send';
  }

  #syncComposer() {
    const els = this.#els;
    const mode = ChatPage.#MODES[this.#composerMode()];
    els.message.placeholder = mode.placeholder;
    if (els.hint.textContent !== mode.hint) {
      els.hint.hidden = true;
      els.hint.textContent = '';
    }
  }

  #syncWorking() {
    const state = this.#state;
    const wanted = state.running && state.openQuestionId === null;
    if (!wanted) {
      if (state.working) {
        state.working.remove();
        state.working = null;
      }
      return;
    }

    if (!state.working) {
      state.working = this.#make('p', 'working-line');
      state.working.setAttribute('role', 'status');
    }
    state.working.textContent = state.workingText;
    this.#appendToChat(state.working);
  }

  #syncView() {
    this.#syncComposer();
    this.#syncWorking();
  }

  #showHint(text) {
    this.#els.hint.textContent = text;
    this.#els.hint.hidden = false;
  }

  #appendText(tag, className, text) {
    const node = this.#make(tag, className, String(text));
    this.#appendToChat(node);
  }

  #showPlaceholder(className, text) {
    const placeholder = this.#make('p', className, text);
    this.#els.chat.replaceChildren(placeholder);
  }

  async #loadImage(img, figure, imageId) {
    const conversationId = this.#state.conversationId;
    try {
      const path = `/conversations/${conversationId}/images/${encodeURIComponent(imageId)}`;
      const result = await this.#request('GET', path, undefined, this.#state.chatAbort.signal);
      if (!result.ok) {
        throw new Error(`image ${imageId} of ${conversationId} failed: ${result.status}`);
      }
      const blob = await result.response.blob();
      img.src = URL.createObjectURL(blob);
    } catch {
      img.remove();
      const gone = this.#make('p', 'status-line', '이미지를 더 이상 볼 수 없어요');
      figure.prepend(gone);
    }
  }

  #renderImage(payload) {
    const figure = this.#make('figure', 'chat-image');
    const img = this.#make('img');
    const caption = String(payload.caption || '');
    img.alt = caption;
    figure.append(img);
    if (payload.caption) {
      figure.append(this.#make('figcaption', '', caption));
    }
    this.#appendToChat(figure);
    void this.#loadImage(img, figure, String(payload.imageId));
  }

  async #sendAnswer(question, card, optionId) {
    const answerErrors = {
      INVALID_ANSWER: '답을 보낼 수 없어요. 다시 골라 주세요.',
      QUESTION_EXPIRED: '시간이 지나 이 질문은 닫혔어요.',
      QUESTION_ALREADY_ANSWERED: '이미 답한 질문이에요.',
    };
    if (card.dataset.busy === '1') {
      return;
    }

    const signal = this.#state.chatAbort.signal;
    card.dataset.busy = '1';
    const buttons = card.querySelectorAll('button');
    buttons.forEach((button) => (button.disabled = true));

    const textInput = card.querySelector('input[type="text"]');
    const text = textInput ? textInput.value.trim() : '';
    const body = text ? { optionId, text } : { optionId };
    try {
      const result = await this.#call(
        'POST',
        `/conversations/${this.#state.conversationId}/questions/${encodeURIComponent(question.id)}/answer`,
        body,
      );
      if (result.ok) {
        this.#hideNotice();
        this.#startPolling();
        return;
      }
      const code = result.data && result.data.code;
      this.#showNotice(answerErrors[code] || this.#errorText(result, '답을 보내지 못했어요.'));
      if (code === 'QUESTION_ALREADY_ANSWERED' || code === 'QUESTION_EXPIRED') {
        await this.#syncRun();
      }
    } catch (error) {
      if (error instanceof ChatPage.#Unauthorized || signal.aborted) {
        return;
      }
      this.#showNotice('서버에 연결할 수 없어요. 잠시 뒤 다시 눌러 주세요.');
    }

    card.dataset.busy = '0';
    buttons.forEach((button) => (button.disabled = false));
  }

  async #syncRun() {
    const state = this.#state;
    const result = await this.#call(
      'GET',
      `/conversations/${encodeURIComponent(state.conversationId)}`,
      undefined,
      state.chatAbort.signal,
    );
    if (!result.ok || !result.data) {
      throw new Error(`conversation ${state.conversationId} load failed: ${result.status}`);
    }

    state.runId = result.data.activeRunId;
    if (result.data.activeRunId !== null) {
      this.#startPolling();
      return;
    }
    this.#stopPolling();
    await this.#pollOnce();
    state.openQuestionId = null;
    this.#syncView();
  }

  async #fetchLink(question) {
    const path = `/conversations/${this.#state.conversationId}/questions/${encodeURIComponent(question.id)}/link`;
    const result = await this.#call('GET', path);
    if (!result.ok || !result.data || typeof result.data.url !== 'string') {
      throw new Error(this.#errorText(result, '링크를 가져오지 못했어요.'));
    }
    return result.data.url;
  }

  async #openLoginTab(question, button) {
    const tab = window.open('', '_blank');
    if (!tab) {
      this.#showNotice('새 창이 막혔어요. 이 사이트의 팝업을 허용한 뒤 다시 눌러 주세요.');
      return;
    }

    tab.opener = null;
    button.disabled = true;
    try {
      tab.location.href = await this.#fetchLink(question);
    } catch (error) {
      tab.close();
      if (!(error instanceof ChatPage.#Unauthorized)) {
        this.#showNotice(error.message || '로그인 창을 열지 못했어요.');
      }
    }
    button.disabled = false;
  }

  async #openLiveView(question, card, button) {
    button.disabled = true;
    try {
      const url = await this.#fetchLink(question);
      const wrap = this.#make('div', 'frame-wrap');
      const frame = this.#make('iframe');
      frame.title = '실시간 화면';
      frame.setAttribute('allow', 'autoplay; clipboard-read; clipboard-write');
      frame.setAttribute('referrerpolicy', 'no-referrer');
      frame.setAttribute('src', url);
      wrap.append(frame);
      card.querySelector('.options').before(wrap);
      button.hidden = true;
    } catch (error) {
      button.disabled = false;
      if (!(error instanceof ChatPage.#Unauthorized)) {
        this.#showNotice(error.message || '화면을 열지 못했어요.');
      }
    }
  }

  #renderOption(question, card, option, index) {
    const item = this.#make('li');
    const button = this.#make('button', 'option');
    button.type = 'button';
    if (option.recommended) {
      button.classList.add('recommended');
    }

    const num = this.#make('span', 'num', String(index + 1));
    const label = this.#make('span', 'label', String(option.label));
    button.append(num, label);
    if (option.recommended) {
      button.append(this.#make('span', 'badge', '추천'));
    }
    const focusesMainInput = question.kind === 'ask_user' && option.id === 'text';
    button.addEventListener('click', () =>
      focusesMainInput
        ? this.#els.message.focus()
        : this.#sendAnswer(question, card, String(option.id)).catch(() => this.#showNotice('답을 보내지 못했어요.')),
    );
    item.append(button);
    return item;
  }

  #renderQuestion(question) {
    const card = this.#make('section', 'card open');
    card.dataset.questionId = question.id;
    if (question.kind === 'use_live_view') {
      card.classList.add('wide');
    }
    const text = this.#make('p', 'card-text', String(question.text));
    card.append(text);

    if (question.hasLink) {
      const isLive = question.kind === 'use_live_view';
      const link = this.#make('button', 'primary link-button', isLive ? '화면 열기' : '로그인 창 열기');
      link.type = 'button';
      link.addEventListener('click', () =>
        isLive ? void this.#openLiveView(question, card, link) : void this.#openLoginTab(question, link),
      );
      card.append(link);
    }

    if (question.allowsText && question.kind !== 'ask_user') {
      const input = this.#make('input');
      input.type = 'text';
      input.setAttribute('aria-label', '직접 입력');
      input.placeholder = '직접 입력';
      input.maxLength = 4000;
      card.append(input);
    }

    const list = this.#make('ol', 'options');
    question.options.forEach((option, index) => list.append(this.#renderOption(question, card, option, index)));
    card.append(list);

    this.#state.cards.set(question.id, { card, question });
    this.#appendToChat(card);
  }

  #closeQuestion(payload) {
    const closedText = { expired: '시간이 지나 닫혔어요', cancelled: '취소되었어요' };
    const entry = this.#state.cards.get(payload.questionId);
    if (!entry) {
      return;
    }

    const { card, question } = entry;
    let chosen = closedText[payload.status] || '';
    if (payload.status === 'answered') {
      const option = question.options.find((candidate) => candidate.id === payload.optionId);
      chosen = `선택: ${option ? option.label : payload.optionId}`;
    }

    card.className = 'card closed';
    const text = this.#make('p', 'card-text', String(question.text));
    const answer = this.#make('p', 'chosen', chosen);
    card.replaceChildren(text, answer);
    if (payload.text !== undefined) {
      const bubble = this.#make('div', 'bubble user', String(payload.text));
      card.after(bubble);
    }
  }

  #applyEvent(event) {
    const payload = event.payload || {};
    switch (event.type) {
      case 'user_message':
        this.#appendText('div', 'bubble user', payload.text);
        break;
      case 'run_started':
        this.#state.running = true;
        this.#state.runId = payload.runId;
        this.#state.workingText = ChatPage.#WORKING_TEXT;
        break;
      case 'step':
        this.#appendText('p', 'status-line', payload.text);
        this.#state.workingText = String(payload.text);
        break;
      case 'notice':
        this.#appendText('p', 'status-line notice-line', payload.text);
        break;
      case 'image':
        this.#renderImage(payload);
        break;
      case 'question_asked':
        this.#state.openQuestionId = payload.question.id;
        this.#state.workingText = ChatPage.#WORKING_TEXT;
        this.#renderQuestion(payload.question);
        break;
      case 'question_closed':
        if (this.#state.openQuestionId === payload.questionId) {
          this.#state.openQuestionId = null;
        }
        this.#closeQuestion(payload);
        break;
      case 'run_ended':
        this.#state.running = false;
        this.#state.runId = null;
        this.#state.openQuestionId = null;
        this.#state.workingText = ChatPage.#WORKING_TEXT;
        this.#appendText('div', 'bubble agent', payload.answer);
        break;
      default:
        break;
    }
    this.#syncView();
  }

  #requestEvents(signal) {
    const { conversationId, lastSeq } = this.#state;
    return this.#call('GET', `/conversations/${conversationId}/events?after=${lastSeq}`, undefined, signal);
  }

  async #fetchEvents(signal, firstResult) {
    const pageSize = 200;
    const state = this.#state;
    let result = firstResult || (await this.#requestEvents(signal));
    let more = true;
    while (more) {
      if (signal.aborted) {
        return;
      } else if (result.status === 404) {
        sessionStorage.removeItem(ChatPage.#CONVERSATION_STORAGE);
        state.conversationId = null;
        this.#resetChat();
        this.#showPlaceholder('empty', '이전 대화를 찾을 수 없어요. 새로 시작해 보세요.');
        return;
      } else if (!result.ok || !result.data) {
        throw new Error(`events of ${state.conversationId} after ${state.lastSeq} failed: ${result.status}`);
      }

      const events = result.data.events;
      events.forEach((event) => {
        if (event.seq <= state.lastSeq) {
          return;
        }
        state.lastSeq = event.seq;
        this.#applyEvent(event);
      });
      more = events.length >= pageSize;
      if (more) {
        result = await this.#requestEvents(signal);
      }
    }
  }

  #pollOnce() {
    const state = this.#state;
    if (!state.conversationId) {
      return Promise.resolve();
    } else if (state.inflight) {
      return state.inflight;
    } else {
      state.inflight = this.#poll(state.chatAbort.signal);
      return state.inflight;
    }
  }

  async #poll(signal) {
    try {
      await this.#fetchEvents(signal);
      this.#showConnection('');
    } catch (error) {
      if (!(error instanceof ChatPage.#Unauthorized) && !signal.aborted) {
        this.#showConnection('연결이 불안정해요. 다시 시도하는 중이에요…');
      }
    } finally {
      if (!signal.aborted) {
        this.#state.inflight = null;
        this.#els.cancelRun.hidden = !this.#state.running;
      }
    }
  }

  #schedule() {
    const pollMs = 1000;
    const state = this.#state;
    if (state.timer || !state.running) {
      return;
    }
    state.timer = setTimeout(async () => {
      state.timer = null;
      await this.#pollOnce();
      this.#schedule();
    }, pollMs);
  }

  #startPolling() {
    this.#state.running = true;
    this.#els.cancelRun.hidden = false;
    this.#syncView();
    void this.#pollOnce().then(() => this.#schedule());
  }

  async #loadConversation(conversationId) {
    const state = this.#state;
    this.#resetChat();
    const signal = state.chatAbort.signal;
    state.conversationId = conversationId;
    sessionStorage.setItem(ChatPage.#CONVERSATION_STORAGE, conversationId);
    this.#showPlaceholder('loading', '대화를 불러오는 중이에요…');
    const welcome = '무엇을 도와드릴까요? 아래에 요청을 적어 보세요.';

    try {
      const [result, firstEvents] = await Promise.all([
        this.#call('GET', `/conversations/${encodeURIComponent(conversationId)}`, undefined, signal),
        this.#requestEvents(signal),
      ]);
      if (result.status === 404) {
        sessionStorage.removeItem(ChatPage.#CONVERSATION_STORAGE);
        state.conversationId = null;
        this.#showPlaceholder('empty', welcome);
        return;
      } else if (!result.ok) {
        throw new Error(`conversation ${conversationId} load failed: ${result.status}`);
      }

      await this.#fetchEvents(signal, firstEvents);
      if (signal.aborted) {
        return;
      }

      if (!this.#els.chat.children.length) {
        this.#showPlaceholder('empty', welcome);
      }
      state.running = Boolean(result.data.activeRunId);
      state.runId = result.data.activeRunId;
      if (state.running) {
        this.#startPolling();
      }
      this.#syncView();
    } catch (error) {
      if (error instanceof ChatPage.#Unauthorized || signal.aborted) {
        return;
      }
      this.#showPlaceholder('empty', '대화를 불러오지 못했어요. 페이지를 새로고침해 주세요.');
    }
  }

  async #ensureConversation() {
    const state = this.#state;
    if (state.conversationId) {
      return;
    }

    const result = await this.#call('POST', '/conversations');
    if (!result.ok || !result.data) {
      throw new Error(`create conversation failed: ${result.status}`);
    }
    state.conversationId = result.data.conversationId;
    sessionStorage.setItem(ChatPage.#CONVERSATION_STORAGE, state.conversationId);
  }

  #handleBusy(data) {
    const other = data && data.activeConversationId;
    if (other && other !== this.#state.conversationId) {
      this.#showNotice(`다른 대화(${other})에서 작업이 진행 중이에요. 끝난 뒤에 다시 보내 주세요.`, {
        label: '그 대화로 이동',
        run: () => {
          this.#hideNotice();
          void this.#loadConversation(other);
        },
      });
      return;
    }
    this.#showNotice('이 대화에서 이미 작업이 진행 중이에요. 끝나면 다시 보내 주세요.');
    this.#startPolling();
  }

  #finishSend() {
    this.#els.message.value = '';
    this.#hideNotice();
    this.#startPolling();
  }

  async #postMessage(text) {
    await this.#ensureConversation();
    const state = this.#state;
    const result = await this.#call('POST', `/conversations/${state.conversationId}/messages`, {
      clientMessageId: this.#newId(),
      text,
    });
    if (result.status === 202) {
      this.#finishSend();
    } else if (result.status === 409 && result.data && result.data.code === 'RUN_IN_PROGRESS') {
      this.#handleBusy(result.data);
    } else {
      this.#showNotice(this.#errorText(result, '메시지를 보내지 못했어요.'));
    }
  }

  async #postTextAnswer(text) {
    const state = this.#state;
    const staleAnswerCodes = ['QUESTION_EXPIRED', 'NOT_FOUND', 'QUESTION_ALREADY_ANSWERED'];
    const path = `/conversations/${state.conversationId}/questions/${encodeURIComponent(state.openQuestionId)}/answer`;
    const result = await this.#call('POST', path, { optionId: 'text', text });
    if (result.ok) {
      this.#finishSend();
      return;
    }

    const code = result.data && result.data.code;
    if (staleAnswerCodes.includes(code)) {
      await this.#postMessage(text);
    } else {
      this.#showNotice(this.#errorText(result, '답을 보내지 못했어요.'));
    }
  }

  async #sendMessage() {
    const els = this.#els;
    const state = this.#state;
    const text = els.message.value.trim();
    if (!text || state.sending) {
      return;
    }

    const mode = this.#composerMode();
    const hint = ChatPage.#MODES[mode].hint;
    if (hint) {
      this.#showHint(hint);
      return;
    }

    state.sending = true;
    els.send.disabled = true;
    try {
      if (mode === 'answer') {
        await this.#postTextAnswer(text);
      } else {
        await this.#postMessage(text);
      }
    } catch (error) {
      if (!(error instanceof ChatPage.#Unauthorized)) {
        this.#showNotice('서버에 연결할 수 없어요. 잠시 뒤 다시 보내 주세요.');
      }
    }

    state.sending = false;
    els.send.disabled = false;
  }

  async #cancelRun() {
    const state = this.#state;
    if (!state.conversationId || !state.runId) {
      return;
    }

    this.#els.cancelRun.disabled = true;
    try {
      await this.#call('POST', `/conversations/${state.conversationId}/runs/${encodeURIComponent(state.runId)}/cancel`);
      this.#startPolling();
    } catch (error) {
      if (!(error instanceof ChatPage.#Unauthorized)) {
        this.#showNotice('중단하지 못했어요. 다시 눌러 주세요.');
      }
    }
    this.#els.cancelRun.disabled = false;
  }

  #showWarning(text) {
    this.#els.warningText.textContent = text;
    this.#els.warning.hidden = !text;
  }

  async #savePermission(level) {
    try {
      const result = await this.#call('PUT', '/me/permission', { level });
      if (!result.ok) {
        throw new Error(this.#errorText(result, '권한을 바꾸지 못했어요.'));
      }
      this.#state.permissionLevel = result.data.permissionLevel;
      this.#hideNotice();
    } catch (error) {
      if (error instanceof ChatPage.#Unauthorized) {
        return;
      }
      this.#showNotice(error.message || '서버에 연결할 수 없어요.');
    }
    this.#els.permission.value = this.#state.permissionLevel;
  }

  async #deleteLogins() {
    this.#els.deleteConfirm.hidden = true;
    try {
      const result = await this.#call('DELETE', '/me/logins');
      if (result.status === 409) {
        this.#showNotice('작업이 진행 중이라 지울 수 없어요. 끝난 뒤에 다시 눌러 주세요.');
      } else if (!result.ok) {
        this.#showNotice(this.#errorText(result, '삭제하지 못했어요.'));
      } else {
        this.#showNotice('저장된 로그인 정보를 지웠어요. 각 사이트에 로그인된 세션은 그대로 유효해요.');
      }
    } catch (error) {
      if (!(error instanceof ChatPage.#Unauthorized)) {
        this.#showNotice('서버에 연결할 수 없어요.');
      }
    }
  }

  #enterApp(me) {
    const levelNames = ['ask_every_time', 'ask_before_changes', 'allow_all'];
    const els = this.#els;
    const state = this.#state;
    els.keyView.hidden = true;
    els.appView.hidden = false;
    els.who.textContent = String(me.displayName);

    state.permissionLevel = levelNames.includes(me.permissionLevel) ? me.permissionLevel : null;
    if (state.permissionLevel) {
      els.permission.value = state.permissionLevel;
    }

    const saved = sessionStorage.getItem(ChatPage.#CONVERSATION_STORAGE);
    if (saved) {
      void this.#loadConversation(saved);
    } else {
      this.#resetChat();
      state.conversationId = null;
      this.#showPlaceholder('empty', '무엇을 도와드릴까요? 아래에 요청을 적어 보세요.');
    }
  }

  async #tryKey(key, quiet) {
    const state = this.#state;
    state.key = key;
    try {
      const result = await this.#request('GET', '/me');
      if (result.status === 401) {
        state.key = null;
        sessionStorage.removeItem(ChatPage.#KEY_STORAGE);
        this.#showKeyForm(quiet ? '' : '접근 키가 올바르지 않아요');
      } else if (!result.ok || !result.data) {
        throw new Error(`me failed: ${result.status}`);
      } else {
        this.#enterApp(result.data);
        sessionStorage.setItem(ChatPage.#KEY_STORAGE, key);
      }
    } catch {
      state.key = null;
      this.#showKeyForm('서버에 연결할 수 없어요. 잠시 뒤 다시 시도해 주세요.');
    }
  }
}

new ChatPage().start();
