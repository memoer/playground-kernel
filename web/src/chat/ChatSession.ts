import { ApiClient, Unauthorized, type ApiResult } from '../api/ApiClient.ts';
import {
  busyBodySchema,
  conversationSchema,
  createdConversationSchema,
  eventsResponseSchema,
  linkSchema,
  type Question,
} from '../api/schemas.ts';
import { Transcript } from './Transcript.ts';

export type Notice = { tone: 'error' | 'success'; text: string; action?: { label: string; run: () => void } };
type Placeholder = { className: 'empty' | 'loading'; title: string; detail?: string };
export type ComposerMode = 'send' | 'answer' | 'card' | 'working';
export type AnswerOutcome = 'sent' | 'retry';

export type ChatSnapshot = {
  transcript: Transcript;
  placeholder: Placeholder | null;
  conversationId: string | null;
  notice: Notice | null;
  connection: string;
  sending: boolean;
  cancelling: boolean;
  mode: ComposerMode;
};

type Listener = () => void;

export class ChatSession {
  public static readonly MODES: Record<ComposerMode, { placeholder: string; hint: string; blocked: boolean }> = {
    send: { placeholder: '무엇을 도와드릴까요?', hint: '', blocked: false },
    answer: { placeholder: '위 질문에 답을 적어 주세요', hint: '', blocked: false },
    card: { placeholder: '위 카드에서 골라 주세요', hint: '위 카드에서 골라 주세요.', blocked: true },
    working: {
      placeholder: '작업이 끝나면 보낼 수 있어요',
      hint: '작업 중이에요. 멈추려면 중단을 누르세요.',
      blocked: true,
    },
  };

  private static readonly CONVERSATION_STORAGE = 'conversationId';
  private static readonly PAGE_SIZE = 200;
  private static readonly POLL_MS = 1000;
  private static readonly WELCOME: Placeholder = {
    className: 'empty',
    title: '무엇을 도와드릴까요?',
    detail: '아래에 요청을 적어 보세요.',
  };
  private static readonly STALE_ANSWER_CODES = ['QUESTION_EXPIRED', 'NOT_FOUND', 'QUESTION_ALREADY_ANSWERED'];
  private static readonly ANSWER_ERRORS: Record<string, string> = {
    INVALID_ANSWER: '답을 보낼 수 없어요. 다시 골라 주세요.',
    QUESTION_EXPIRED: '시간이 지나 이 질문은 닫혔어요.',
    QUESTION_ALREADY_ANSWERED: '이미 답한 질문이에요.',
  };

  private snapshot: ChatSnapshot = ChatSession.initialSnapshot();
  private readonly listeners = new Set<Listener>();
  private abort = new AbortController();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private inflight: Promise<void> | null = null;
  private sending = false;
  private disposed = false;

  public constructor(private readonly api: ApiClient) {}

  public readonly subscribe = (listener: Listener): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  public readonly getSnapshot = (): ChatSnapshot => this.snapshot;

  public start(): void {
    this.disposed = false;
    const saved = sessionStorage.getItem(ChatSession.CONVERSATION_STORAGE);
    if (saved) {
      this.loadConversation(saved).catch(ChatSession.report);
    } else {
      this.resetChat();
      this.update({ conversationId: null, placeholder: ChatSession.WELCOME });
    }
  }

  public dispose(): void {
    this.disposed = true;
    this.resetChat();
  }

  public showNotice(text: string, action?: Notice['action']): void {
    this.update({ notice: { tone: 'error', text, ...(action && { action }) } });
  }

  public showSuccess(text: string): void {
    this.update({ notice: { tone: 'success', text } });
  }

  public hideNotice(): void {
    this.update({ notice: null });
  }

  public async send(rawText: string): Promise<boolean> {
    const text = rawText.trim();
    if (!text || this.sending) {
      return false;
    }

    const { mode } = this.snapshot;
    if (ChatSession.MODES[mode].blocked) {
      return false;
    }

    this.sending = true;
    this.update({ sending: true });
    let accepted = false;
    try {
      accepted = mode === 'answer' ? await this.postTextAnswer(text) : await this.postMessage(text);
    } catch (error) {
      if (!(error instanceof Unauthorized)) {
        this.showNotice('서버에 연결할 수 없어요. 잠시 뒤 다시 보내 주세요.');
      }
    }
    this.sending = false;
    this.update({ sending: false });
    return accepted;
  }

  public async cancelRun(): Promise<void> {
    const { conversationId, transcript } = this.snapshot;
    if (!conversationId || !transcript.runId) {
      return;
    }

    this.update({ cancelling: true });
    try {
      await this.api.call(
        'POST',
        `/conversations/${conversationId}/runs/${encodeURIComponent(transcript.runId)}/cancel`,
      );
      this.startPolling();
    } catch (error) {
      if (!(error instanceof Unauthorized)) {
        this.showNotice('중단하지 못했어요. 다시 눌러 주세요.');
      }
    }
    this.update({ cancelling: false });
  }

  public async answer(question: Question, optionId: string, text: string): Promise<AnswerOutcome> {
    const signal = this.abort.signal;
    const body = text ? { optionId, text } : { optionId };
    try {
      const path = `/conversations/${this.snapshot.conversationId}/questions/${encodeURIComponent(question.id)}/answer`;
      const result = await this.api.call('POST', path, body);
      if (result.ok) {
        this.hideNotice();
        this.startPolling();
        return 'sent';
      }
      const code = ApiClient.errorCode(result);
      this.showNotice(
        (code && ChatSession.ANSWER_ERRORS[code]) || ApiClient.errorText(result, '답을 보내지 못했어요.'),
      );
      if (code === 'QUESTION_ALREADY_ANSWERED' || code === 'QUESTION_EXPIRED') {
        await this.syncRun();
      }
    } catch (error) {
      if (error instanceof Unauthorized || signal.aborted) {
        return 'sent';
      }
      this.showNotice('서버에 연결할 수 없어요. 잠시 뒤 다시 눌러 주세요.');
    }
    return 'retry';
  }

  public async fetchLink(question: Question): Promise<string> {
    const path = `/conversations/${this.snapshot.conversationId}/questions/${encodeURIComponent(question.id)}/link`;
    const result = await this.api.call('GET', path);
    const link = ApiClient.parse(result, linkSchema);
    if (!result.ok || !link) {
      throw new Error(ApiClient.errorText(result, '링크를 가져오지 못했어요.'));
    }
    return link.url;
  }

  public loadImage(imageId: string, signal: AbortSignal): Promise<Blob> {
    const path = `/conversations/${this.snapshot.conversationId}/images/${encodeURIComponent(imageId)}`;
    return this.api.request('GET', path, undefined, signal).then((result) => {
      if (!result.ok) {
        throw new Error(`image ${imageId} failed: ${result.status}`);
      }
      return result.response.blob();
    });
  }

  private static initialSnapshot(): ChatSnapshot {
    return {
      transcript: Transcript.empty(),
      placeholder: null,
      conversationId: null,
      notice: null,
      connection: '',
      sending: false,
      cancelling: false,
      mode: 'send',
    };
  }

  private static newId(): string {
    if (typeof crypto.randomUUID === 'function') {
      return crypto.randomUUID();
    }
    return `m-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  }

  private static readonly report = (error: unknown): void => {
    console.error(error);
  };

  private static composerMode(transcript: Transcript): ComposerMode {
    const open = transcript.openQuestion;
    if (transcript.openQuestionId !== null && open) {
      return open.kind === 'ask_user' ? 'answer' : 'card';
    }
    return transcript.running ? 'working' : 'send';
  }

  private update(changes: Partial<ChatSnapshot>): void {
    if (this.disposed) {
      return;
    }
    const next = { ...this.snapshot, ...changes };
    this.snapshot = { ...next, mode: ChatSession.composerMode(next.transcript) };
    this.listeners.forEach((listener) => listener());
  }

  private updateTranscript(transcript: Transcript): void {
    this.update({ transcript });
  }

  private stopPolling(): void {
    if (this.timer) {
      clearTimeout(this.timer);
    }
    this.timer = null;
    this.updateTranscript(this.snapshot.transcript.with({ running: false }));
  }

  private resetChat(): void {
    this.stopPolling();
    this.abort.abort();
    this.abort = new AbortController();
    this.inflight = null;
    this.update({ transcript: Transcript.empty(), placeholder: null });
  }

  private startPolling(): void {
    this.updateTranscript(this.snapshot.transcript.with({ running: true }));
    this.pollOnce()
      .then(() => this.schedule())
      .catch(ChatSession.report);
  }

  private schedule(): void {
    if (this.timer || !this.snapshot.transcript.running) {
      return;
    }
    this.timer = setTimeout(() => {
      this.timer = null;
      this.pollOnce()
        .then(() => this.schedule())
        .catch(ChatSession.report);
    }, ChatSession.POLL_MS);
  }

  private pollOnce(): Promise<void> {
    if (!this.snapshot.conversationId) {
      return Promise.resolve();
    }
    this.inflight ??= this.poll(this.abort.signal);
    return this.inflight;
  }

  private async poll(signal: AbortSignal): Promise<void> {
    try {
      await this.fetchEvents(signal);
      this.update({ connection: '' });
    } catch (error) {
      if (!(error instanceof Unauthorized) && !signal.aborted) {
        this.update({ connection: '연결이 불안정해요. 다시 시도하는 중이에요…' });
      }
    } finally {
      if (!signal.aborted) {
        this.inflight = null;
      }
    }
  }

  private requestEvents(signal: AbortSignal): Promise<ApiResult> {
    const { conversationId, transcript } = this.snapshot;
    return this.api.call(
      'GET',
      `/conversations/${conversationId}/events?after=${transcript.lastSeq}`,
      undefined,
      signal,
    );
  }

  private async fetchEvents(signal: AbortSignal, firstResult?: ApiResult): Promise<void> {
    let result = firstResult ?? (await this.requestEvents(signal));
    let more = true;
    while (more) {
      if (signal.aborted) {
        return;
      } else if (result.status === 404) {
        sessionStorage.removeItem(ChatSession.CONVERSATION_STORAGE);
        this.resetChat();
        this.update({
          conversationId: null,
          placeholder: { className: 'empty', title: '이전 대화를 찾을 수 없어요.', detail: '새로 시작해 보세요.' },
        });
        return;
      }
      const page = ApiClient.parse(result, eventsResponseSchema);
      if (!result.ok || !page) {
        throw new Error(`events of ${this.snapshot.conversationId} failed: ${result.status}`);
      }

      this.updateTranscript(this.snapshot.transcript.applyAll(page.events));
      more = page.events.length >= ChatSession.PAGE_SIZE;
      if (more) {
        result = await this.requestEvents(signal);
      }
    }
  }

  private async syncRun(): Promise<void> {
    const { conversationId } = this.snapshot;
    const result = await this.api.call(
      'GET',
      `/conversations/${encodeURIComponent(conversationId ?? '')}`,
      undefined,
      this.abort.signal,
    );
    const conversation = ApiClient.parse(result, conversationSchema);
    if (!result.ok || !conversation) {
      throw new Error(`conversation ${conversationId} load failed: ${result.status}`);
    }

    this.updateTranscript(this.snapshot.transcript.with({ runId: conversation.activeRunId }));
    if (conversation.activeRunId !== null) {
      this.startPolling();
      return;
    }
    this.stopPolling();
    await this.pollOnce();
    this.updateTranscript(this.snapshot.transcript.with({ openQuestionId: null }));
  }

  private async loadConversation(conversationId: string): Promise<void> {
    this.resetChat();
    const signal = this.abort.signal;
    sessionStorage.setItem(ChatSession.CONVERSATION_STORAGE, conversationId);
    this.update({
      conversationId,
      placeholder: { className: 'loading', title: '대화를 불러오는 중이에요…' },
    });

    try {
      const [result, firstEvents] = await Promise.all([
        this.api.call('GET', `/conversations/${encodeURIComponent(conversationId)}`, undefined, signal),
        this.requestEvents(signal),
      ]);
      if (result.status === 404) {
        sessionStorage.removeItem(ChatSession.CONVERSATION_STORAGE);
        this.update({ conversationId: null, placeholder: ChatSession.WELCOME });
        return;
      }
      const conversation = ApiClient.parse(result, conversationSchema);
      if (!result.ok || !conversation) {
        throw new Error(`conversation ${conversationId} load failed: ${result.status}`);
      }

      await this.fetchEvents(signal, firstEvents);
      if (signal.aborted) {
        return;
      }

      const running = conversation.activeRunId !== null;
      this.update({
        placeholder: ChatSession.WELCOME,
        transcript: this.snapshot.transcript.with({ running, runId: conversation.activeRunId }),
      });
      if (running) {
        this.startPolling();
      }
    } catch (error) {
      if (error instanceof Unauthorized || signal.aborted) {
        return;
      }
      this.update({
        placeholder: { className: 'empty', title: '대화를 불러오지 못했어요.', detail: '페이지를 새로고침해 주세요.' },
      });
    }
  }

  private async ensureConversation(): Promise<string> {
    const existing = this.snapshot.conversationId;
    if (existing) {
      return existing;
    }

    const result = await this.api.call('POST', '/conversations');
    const created = ApiClient.parse(result, createdConversationSchema);
    if (!result.ok || !created) {
      throw new Error(`create conversation failed: ${result.status}`);
    }
    sessionStorage.setItem(ChatSession.CONVERSATION_STORAGE, created.conversationId);
    this.update({ conversationId: created.conversationId });
    return created.conversationId;
  }

  private handleBusy(other: string | undefined): void {
    if (other && other !== this.snapshot.conversationId) {
      this.showNotice(`다른 대화(${other})에서 작업이 진행 중이에요. 끝난 뒤에 다시 보내 주세요.`, {
        label: '그 대화로 이동',
        run: () => {
          this.hideNotice();
          this.loadConversation(other).catch(ChatSession.report);
        },
      });
      return;
    }
    this.showNotice('이 대화에서 이미 작업이 진행 중이에요. 끝나면 다시 보내 주세요.');
    this.startPolling();
  }

  private finishSend(): true {
    this.hideNotice();
    this.startPolling();
    return true;
  }

  private async postMessage(text: string): Promise<boolean> {
    const conversationId = await this.ensureConversation();
    const result = await this.api.call('POST', `/conversations/${conversationId}/messages`, {
      clientMessageId: ChatSession.newId(),
      text,
    });
    if (result.status === 202) {
      return this.finishSend();
    } else if (result.status === 409 && ApiClient.errorCode(result) === 'RUN_IN_PROGRESS') {
      this.handleBusy(ApiClient.parse(result, busyBodySchema)?.activeConversationId);
    } else {
      this.showNotice(ApiClient.errorText(result, '메시지를 보내지 못했어요.'));
    }
    return false;
  }

  private async postTextAnswer(text: string): Promise<boolean> {
    const { conversationId, transcript } = this.snapshot;
    const path = `/conversations/${conversationId}/questions/${encodeURIComponent(transcript.openQuestionId ?? '')}/answer`;
    const result = await this.api.call('POST', path, { optionId: 'text', text });
    if (result.ok) {
      return this.finishSend();
    }

    const code = ApiClient.errorCode(result);
    if (code && ChatSession.STALE_ANSWER_CODES.includes(code)) {
      return this.postMessage(text);
    }
    this.showNotice(ApiClient.errorText(result, '답을 보내지 못했어요.'));
    return false;
  }
}
