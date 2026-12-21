(() => {
  'use strict';

  const KEY_STORAGE = 'accessKey';
  const CONVERSATION_STORAGE = 'conversationId';
  const POLL_MS = 1000;
  const PAGE_SIZE = 200;
  const LEVEL_NAMES = ['ask_every_time', 'ask_before_changes', 'allow_all'];
  const ALLOW_ALL_WARNING = '결제와 삭제도 묻지 않고 진행합니다. 속임수가 있는 페이지를 만나면 위험할 수 있어요.';
  const CLOSED_TEXT = { expired: '시간이 지나 닫혔어요', cancelled: '취소되었어요' };
  const ANSWER_ERRORS = {
    INVALID_ANSWER: '답을 보낼 수 없어요. 다시 골라 주세요.',
    QUESTION_EXPIRED: '시간이 지나 이 질문은 닫혔어요.',
    QUESTION_ALREADY_ANSWERED: '이미 답한 질문이에요.',
  };

  const $ = (id) => document.getElementById(id);
  const els = {
    keyView: $('key-view'),
    keyForm: $('key-form'),
    keyInput: $('key-input'),
    keyError: $('key-error'),
    appView: $('app-view'),
    who: $('who'),
    cancelRun: $('cancel-run'),
    permission: $('permission'),
    warning: $('allow-all-warning'),
    warningText: $('allow-all-text'),
    warningConfirm: $('allow-all-confirm'),
    warningCancel: $('allow-all-cancel'),
    deleteLogins: $('delete-logins'),
    deleteConfirm: $('delete-confirm'),
    deleteYes: $('delete-yes'),
    deleteNo: $('delete-no'),
    notice: $('notice'),
    noticeText: $('notice-text'),
    noticeAction: $('notice-action'),
    connection: $('connection'),
    chat: $('chat'),
    composer: $('composer'),
    message: $('message'),
    send: $('send'),
  };

  const state = {
    key: null,
    conversationId: null,
    lastSeq: 0,
    running: false,
    runId: null,
    timer: null,
    inflight: null,
    sending: false,
    permissionLevel: null,
    cards: new Map(),
    typed: new Map(),
  };

  const make = (tag, className, text) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  };

  const newId = () => {
    if (window.crypto && typeof window.crypto.randomUUID === 'function') return window.crypto.randomUUID();
    return `m-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  };

  class Unauthorized extends Error {}

  const request = async (method, path, body) => {
    const headers = { Authorization: `Bearer ${state.key}` };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const response = await fetch(path, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      cache: 'no-store',
    });
    const isJson = (response.headers.get('content-type') || '').includes('application/json');
    const data = isJson ? await response.json().catch(() => null) : null;
    return { status: response.status, ok: response.ok, data, response };
  };

  const call = async (method, path, body) => {
    const result = await request(method, path, body);
    if (result.status === 401) {
      signOut('접근 키가 올바르지 않아요');
      throw new Unauthorized();
    }
    return result;
  };

  const showNotice = (text, action) => {
    els.noticeText.textContent = text;
    els.noticeAction.hidden = !action;
    els.noticeAction.onclick = action ? action.run : null;
    if (action) els.noticeAction.textContent = action.label;
    els.notice.hidden = false;
  };

  const hideNotice = () => {
    els.notice.hidden = true;
    els.noticeText.textContent = '';
  };

  const showConnection = (text) => {
    els.connection.textContent = text || '';
    els.connection.hidden = !text;
  };

  const errorText = (result, fallback) => (result.data && result.data.message ? result.data.message : fallback);

  const stopPolling = () => {
    state.running = false;
    if (state.timer) clearTimeout(state.timer);
    state.timer = null;
    els.cancelRun.hidden = true;
  };

  const resetChat = () => {
    stopPolling();
    state.lastSeq = 0;
    state.runId = null;
    state.cards.clear();
    state.typed.clear();
    els.chat.replaceChildren();
  };

  const showKeyForm = (error) => {
    els.appView.hidden = true;
    els.keyView.hidden = false;
    els.keyError.textContent = error || '';
    els.keyError.hidden = !error;
    els.keyInput.value = '';
    els.keyInput.focus();
  };

  const signOut = (error) => {
    resetChat();
    sessionStorage.removeItem(KEY_STORAGE);
    sessionStorage.removeItem(CONVERSATION_STORAGE);
    state.key = null;
    state.conversationId = null;
    showKeyForm(error);
  };

  const nearBottom = () => els.chat.scrollHeight - els.chat.scrollTop - els.chat.clientHeight < 80;

  const appendToChat = (node) => {
    const stick = nearBottom();
    const placeholder = els.chat.querySelector('.empty, .loading');
    if (placeholder) placeholder.remove();
    els.chat.append(node);
    if (stick) els.chat.scrollTop = els.chat.scrollHeight;
  };

  const showPlaceholder = (className, text) => {
    els.chat.replaceChildren(make('p', className, text));
  };

  const loadImage = async (img, figure, imageId) => {
    try {
      const result = await request(
        'GET',
        `/conversations/${state.conversationId}/images/${encodeURIComponent(imageId)}`,
      );
      if (!result.ok) throw new Error('image gone');
      const blob = await result.response.blob();
      img.src = URL.createObjectURL(blob);
    } catch {
      img.remove();
      figure.prepend(make('p', 'status-line', '이미지를 더 이상 볼 수 없어요'));
    }
  };

  const renderImage = (payload) => {
    const figure = make('figure', 'chat-image');
    const img = make('img');
    img.alt = String(payload.caption || '');
    figure.append(img);
    if (payload.caption) figure.append(make('figcaption', '', String(payload.caption)));
    appendToChat(figure);
    void loadImage(img, figure, String(payload.imageId));
  };

  const sendAnswer = async (question, card, optionId) => {
    if (card.dataset.busy === '1') return;
    card.dataset.busy = '1';
    const buttons = card.querySelectorAll('button');
    buttons.forEach((button) => (button.disabled = true));
    const textInput = card.querySelector('input[type="text"]');
    const text = textInput ? textInput.value.trim() : '';
    const body = text ? { optionId, text } : { optionId };
    try {
      const result = await call(
        'POST',
        `/conversations/${state.conversationId}/questions/${encodeURIComponent(question.id)}/answer`,
        body,
      );
      if (result.ok) {
        if (text) state.typed.set(question.id, text);
        hideNotice();
        startPolling();
        return;
      }
      const code = result.data && result.data.code;
      showNotice(ANSWER_ERRORS[code] || errorText(result, '답을 보내지 못했어요.'));
      if (code === 'QUESTION_ALREADY_ANSWERED' || code === 'QUESTION_EXPIRED') startPolling();
    } catch (error) {
      if (error instanceof Unauthorized) return;
      showNotice('서버에 연결할 수 없어요. 잠시 뒤 다시 눌러 주세요.');
    }
    card.dataset.busy = '0';
    buttons.forEach((button) => (button.disabled = false));
  };

  const fetchLink = async (question) => {
    const result = await call(
      'GET',
      `/conversations/${state.conversationId}/questions/${encodeURIComponent(question.id)}/link`,
    );
    if (!result.ok || !result.data || typeof result.data.url !== 'string') {
      throw new Error(errorText(result, '링크를 가져오지 못했어요.'));
    }
    return result.data.url;
  };

  const openLoginTab = async (question, button) => {
    const tab = window.open('', '_blank');
    if (!tab) {
      showNotice('새 창이 막혔어요. 이 사이트의 팝업을 허용한 뒤 다시 눌러 주세요.');
      return;
    }
    tab.opener = null;
    button.disabled = true;
    try {
      tab.location.href = await fetchLink(question);
    } catch (error) {
      tab.close();
      if (!(error instanceof Unauthorized)) showNotice(error.message || '로그인 창을 열지 못했어요.');
    }
    button.disabled = false;
  };

  const openLiveView = async (question, card, button) => {
    button.disabled = true;
    try {
      const url = await fetchLink(question);
      const wrap = make('div', 'frame-wrap');
      const frame = make('iframe');
      frame.title = '실시간 화면';
      frame.setAttribute('allow', 'autoplay; clipboard-read; clipboard-write');
      frame.setAttribute('referrerpolicy', 'no-referrer');
      frame.setAttribute('src', url);
      wrap.append(frame);
      card.querySelector('.options').before(wrap);
      button.hidden = true;
    } catch (error) {
      button.disabled = false;
      if (!(error instanceof Unauthorized)) showNotice(error.message || '화면을 열지 못했어요.');
    }
  };

  const renderOption = (question, card, option, index) => {
    const item = make('li');
    const button = make('button', 'option');
    button.type = 'button';
    if (option.recommended) button.classList.add('recommended');
    button.append(make('span', 'num', String(index + 1)), make('span', 'label', String(option.label)));
    if (option.recommended) button.append(make('span', 'badge', '추천'));
    button.addEventListener('click', () => void sendAnswer(question, card, String(option.id)));
    item.append(button);
    return item;
  };

  const renderQuestion = (question) => {
    const card = make('section', 'card open');
    card.dataset.questionId = question.id;
    if (question.kind === 'use_live_view') card.classList.add('wide');
    card.append(make('p', 'card-text', String(question.text)));

    if (question.hasLink) {
      const isLive = question.kind === 'use_live_view';
      const link = make('button', 'primary link-button', isLive ? '화면 열기' : '로그인 창 열기');
      link.type = 'button';
      link.addEventListener('click', () =>
        isLive ? void openLiveView(question, card, link) : void openLoginTab(question, link),
      );
      card.append(link);
    }

    if (question.allowsText) {
      const input = make('input');
      input.type = 'text';
      input.setAttribute('aria-label', '직접 입력');
      input.placeholder = '직접 입력';
      input.maxLength = 4000;
      card.append(input);
    }

    const list = make('ol', 'options');
    question.options.forEach((option, index) => list.append(renderOption(question, card, option, index)));
    card.append(list);

    state.cards.set(question.id, { card, question });
    appendToChat(card);
  };

  const closeQuestion = (payload) => {
    const entry = state.cards.get(payload.questionId);
    if (!entry) return;
    const { card, question } = entry;
    let chosen = CLOSED_TEXT[payload.status] || '';
    if (payload.status === 'answered') {
      const option = question.options.find((candidate) => candidate.id === payload.optionId);
      chosen = `선택: ${option ? option.label : payload.optionId}`;
      const typed = state.typed.get(question.id);
      if (typed) chosen += ` (${typed})`;
    }
    card.className = 'card closed';
    card.replaceChildren(make('p', 'card-text', String(question.text)), make('p', 'chosen', chosen));
  };

  const applyEvent = (event) => {
    const payload = event.payload || {};
    switch (event.type) {
      case 'user_message':
        appendToChat(make('div', 'bubble user', String(payload.text)));
        break;
      case 'run_started':
        state.running = true;
        state.runId = payload.runId;
        break;
      case 'step':
        appendToChat(make('p', 'status-line', String(payload.text)));
        break;
      case 'notice':
        appendToChat(make('p', 'status-line notice-line', String(payload.text)));
        break;
      case 'image':
        renderImage(payload);
        break;
      case 'question_asked':
        renderQuestion(payload.question);
        break;
      case 'question_closed':
        closeQuestion(payload);
        break;
      case 'run_ended':
        state.running = false;
        state.runId = null;
        appendToChat(make('div', 'bubble agent', String(payload.answer)));
        break;
      default:
        break;
    }
  };

  const fetchEvents = async () => {
    let more = true;
    while (more) {
      const result = await call('GET', `/conversations/${state.conversationId}/events?after=${state.lastSeq}`);
      if (result.status === 404) {
        sessionStorage.removeItem(CONVERSATION_STORAGE);
        state.conversationId = null;
        resetChat();
        showPlaceholder('empty', '이전 대화를 찾을 수 없어요. 새로 시작해 보세요.');
        return;
      }
      if (!result.ok || !result.data) throw new Error('events failed');
      const events = result.data.events;
      events.forEach((event) => {
        if (event.seq <= state.lastSeq) return;
        state.lastSeq = event.seq;
        applyEvent(event);
      });
      more = events.length >= PAGE_SIZE;
    }
  };

  const pollOnce = () => {
    if (!state.conversationId) return Promise.resolve();
    if (state.inflight) return state.inflight;
    state.inflight = (async () => {
      try {
        await fetchEvents();
        showConnection('');
      } catch (error) {
        if (!(error instanceof Unauthorized)) showConnection('연결이 불안정해요. 다시 시도하는 중이에요…');
      } finally {
        state.inflight = null;
        els.cancelRun.hidden = !state.running;
      }
    })();
    return state.inflight;
  };

  const schedule = () => {
    if (state.timer || !state.running) return;
    state.timer = setTimeout(async () => {
      state.timer = null;
      await pollOnce();
      schedule();
    }, POLL_MS);
  };

  function startPolling() {
    state.running = true;
    els.cancelRun.hidden = false;
    void pollOnce().then(schedule);
  }

  const loadConversation = async (conversationId) => {
    resetChat();
    state.conversationId = conversationId;
    sessionStorage.setItem(CONVERSATION_STORAGE, conversationId);
    showPlaceholder('loading', '대화를 불러오는 중이에요…');
    try {
      const result = await call('GET', `/conversations/${encodeURIComponent(conversationId)}`);
      if (result.status === 404) {
        sessionStorage.removeItem(CONVERSATION_STORAGE);
        state.conversationId = null;
        showPlaceholder('empty', '무엇을 도와드릴까요? 아래에 요청을 적어 보세요.');
        return;
      }
      if (!result.ok) throw new Error('load failed');
      await fetchEvents();
      if (!els.chat.children.length) showPlaceholder('empty', '무엇을 도와드릴까요? 아래에 요청을 적어 보세요.');
      state.running = Boolean(result.data.activeRunId);
      state.runId = result.data.activeRunId;
      if (state.running) startPolling();
    } catch (error) {
      if (error instanceof Unauthorized) return;
      showPlaceholder('empty', '대화를 불러오지 못했어요. 페이지를 새로고침해 주세요.');
    }
  };

  const ensureConversation = async () => {
    if (state.conversationId) return state.conversationId;
    const result = await call('POST', '/conversations');
    if (!result.ok || !result.data) throw new Error('create failed');
    state.conversationId = result.data.conversationId;
    sessionStorage.setItem(CONVERSATION_STORAGE, state.conversationId);
    return state.conversationId;
  };

  const handleBusy = (data) => {
    const other = data && data.activeConversationId;
    if (other && other !== state.conversationId) {
      showNotice(`다른 대화(${other})에서 작업이 진행 중이에요. 끝난 뒤에 다시 보내 주세요.`, {
        label: '그 대화로 이동',
        run: () => {
          hideNotice();
          void loadConversation(other);
        },
      });
      return;
    }
    showNotice('이 대화에서 이미 작업이 진행 중이에요. 끝나면 다시 보내 주세요.');
    startPolling();
  };

  const sendMessage = async () => {
    const text = els.message.value.trim();
    if (!text || state.sending) return;
    state.sending = true;
    els.send.disabled = true;
    try {
      await ensureConversation();
      const result = await call('POST', `/conversations/${state.conversationId}/messages`, {
        clientMessageId: newId(),
        text,
      });
      if (result.status === 202) {
        els.message.value = '';
        hideNotice();
        startPolling();
      } else if (result.status === 409 && result.data && result.data.code === 'RUN_IN_PROGRESS') {
        handleBusy(result.data);
      } else {
        showNotice(errorText(result, '메시지를 보내지 못했어요.'));
      }
    } catch (error) {
      if (!(error instanceof Unauthorized)) showNotice('서버에 연결할 수 없어요. 잠시 뒤 다시 보내 주세요.');
    }
    state.sending = false;
    els.send.disabled = false;
  };

  const cancelRun = async () => {
    if (!state.conversationId || !state.runId) return;
    els.cancelRun.disabled = true;
    try {
      await call('POST', `/conversations/${state.conversationId}/runs/${encodeURIComponent(state.runId)}/cancel`);
      startPolling();
    } catch (error) {
      if (!(error instanceof Unauthorized)) showNotice('중단하지 못했어요. 다시 눌러 주세요.');
    }
    els.cancelRun.disabled = false;
  };

  const showWarning = (text) => {
    els.warningText.textContent = text;
    els.warning.hidden = !text;
  };

  const savePermission = async (level) => {
    try {
      const result = await call('PUT', '/me/permission', { level });
      if (!result.ok) throw new Error(errorText(result, '권한을 바꾸지 못했어요.'));
      state.permissionLevel = result.data.permissionLevel;
      hideNotice();
    } catch (error) {
      if (error instanceof Unauthorized) return;
      showNotice(error.message || '서버에 연결할 수 없어요.');
    }
    els.permission.value = state.permissionLevel;
  };

  const deleteLogins = async () => {
    els.deleteConfirm.hidden = true;
    try {
      const result = await call('DELETE', '/me/logins');
      if (result.status === 409) {
        showNotice('작업이 진행 중이라 지울 수 없어요. 끝난 뒤에 다시 눌러 주세요.');
      } else if (!result.ok) {
        showNotice(errorText(result, '삭제하지 못했어요.'));
      } else {
        showNotice('저장된 로그인 정보를 지웠어요. 각 사이트에 로그인된 세션은 그대로 유효해요.');
      }
    } catch (error) {
      if (!(error instanceof Unauthorized)) showNotice('서버에 연결할 수 없어요.');
    }
  };

  const enterApp = async () => {
    const result = await request('GET', '/me');
    if (result.status === 401) return false;
    if (!result.ok || !result.data) throw new Error('me failed');
    els.keyView.hidden = true;
    els.appView.hidden = false;
    els.who.textContent = String(result.data.displayName);
    state.permissionLevel = LEVEL_NAMES.includes(result.data.permissionLevel) ? result.data.permissionLevel : null;
    if (state.permissionLevel) els.permission.value = state.permissionLevel;
    const saved = sessionStorage.getItem(CONVERSATION_STORAGE);
    if (saved) {
      void loadConversation(saved);
    } else {
      resetChat();
      state.conversationId = null;
      showPlaceholder('empty', '무엇을 도와드릴까요? 아래에 요청을 적어 보세요.');
    }
    return true;
  };

  const tryKey = async (key, quiet) => {
    state.key = key;
    try {
      if (await enterApp()) {
        sessionStorage.setItem(KEY_STORAGE, key);
        return;
      }
      state.key = null;
      sessionStorage.removeItem(KEY_STORAGE);
      showKeyForm(quiet ? '' : '접근 키가 올바르지 않아요');
    } catch {
      state.key = null;
      showKeyForm('서버에 연결할 수 없어요. 잠시 뒤 다시 시도해 주세요.');
    }
  };

  els.keyForm.addEventListener('submit', (event) => {
    event.preventDefault();
    const key = els.keyInput.value.trim();
    if (key) void tryKey(key, false);
  });

  els.composer.addEventListener('submit', (event) => {
    event.preventDefault();
    void sendMessage();
  });

  els.message.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      void sendMessage();
    }
  });

  els.cancelRun.addEventListener('click', () => void cancelRun());

  els.permission.addEventListener('change', () => {
    const level = els.permission.value;
    if (level === 'allow_all') {
      els.permission.value = state.permissionLevel;
      showWarning(ALLOW_ALL_WARNING);
      return;
    }
    showWarning('');
    void savePermission(level);
  });

  els.warningConfirm.addEventListener('click', () => {
    showWarning('');
    els.permission.value = 'allow_all';
    void savePermission('allow_all');
  });

  els.warningCancel.addEventListener('click', () => showWarning(''));

  els.deleteLogins.addEventListener('click', () => {
    els.deleteConfirm.hidden = false;
  });
  els.deleteNo.addEventListener('click', () => {
    els.deleteConfirm.hidden = true;
  });
  els.deleteYes.addEventListener('click', () => void deleteLogins());

  const savedKey = sessionStorage.getItem(KEY_STORAGE);
  if (savedKey) {
    void tryKey(savedKey, true);
  } else {
    showKeyForm('');
  }
})();
