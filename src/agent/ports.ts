export type PermissionLevel = 'ask_every_time' | 'ask_before_changes' | 'allow_all';

export type RunResult = 'succeeded' | 'failed' | 'unknown';

export type FailureCode =
  | 'kernel_unavailable'
  | 'browser_limit'
  | 'model_unavailable'
  | 'model_rejected'
  | 'model_refused'
  | 'turn_limit'
  | 'time_limit'
  | 'context_limit'
  | 'question_expired'
  | 'server_restarted'
  | 'internal_error';

export class RunFailedError extends Error {
  public constructor(
    public readonly code: FailureCode,
    options?: ErrorOptions,
  ) {
    super(code, options);
  }
}

export class RunCancelledError extends Error {}

export class BrowserRestartedError extends Error {}

export interface RunContext {
  runId: string;
  conversationId: string;
  userId: string;
  permissionLevel: PermissionLevel;
  userText: string;
  today: string;
  history: { role: 'user' | 'assistant'; text: string }[];
  signal: AbortSignal;
}

export interface RunOutcome {
  status: 'completed' | 'failed' | 'cancelled';
  answer: string;
  result: RunResult;
  failureCode?: FailureCode;
}

export type ToolContent = { type: 'text'; text: string } | { type: 'image'; pngBase64: string };

export type ModelInput =
  | { kind: 'start'; history: RunContext['history']; text: string }
  | { kind: 'tool_result'; toolUseId: string; content: ToolContent[]; isError: boolean };

export interface ModelReply {
  turn:
    | { kind: 'tool_call'; toolUseId: string; name: string; input: unknown }
    | { kind: 'answer'; text: string }
    | { kind: 'refused' }
    | { kind: 'cut_off' };
  inputTokens: number;
  seenUrls: string[];
}

export interface ModelSession {
  next(input: ModelInput, signal: AbortSignal): Promise<ModelReply>;
}

export interface ToolDefinition {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface ModelSetup {
  system: string;
  tools: ToolDefinition[];
}

export const MODEL_SESSIONS = Symbol('MODEL_SESSIONS');

export interface ModelSessions {
  open(setup: ModelSetup): ModelSession;
}

export type PageStatus = 'ok' | 'blocked' | 'unreachable' | 'captcha' | 'secret_on_page';

export interface PageView {
  status: PageStatus;
  url: string;
  title: string;
  text: string;
  part: number;
  parts: number;
  links: string[];
  symptom?: 'captcha' | 'access_denied' | 'rate_limited';
}

export interface ElementFacts {
  name: string;
  tag: string;
  role: string | null;
  inputType: string | null;
  href: string | null;
  formMethod: 'get' | 'post' | null;
  formAction: string | null;
  isSearch: boolean;
  isGuarded: boolean;
  pageUrl: string;
}

export interface PageDialog {
  type: 'alert' | 'confirm' | 'prompt' | 'beforeunload';
  message: string;
}

export interface ActionResult {
  outcome: 'done' | 'not_started' | 'unknown';
  changed: boolean;
  dialog?: PageDialog;
  view?: PageView;
  screenshot?: string;
}

export interface BrowserPage {
  open(url: string): Promise<PageView>;
  read(part: number): Promise<PageView>;
  look(): Promise<string>;
  inspect(ref: string): Promise<ElementFacts | null>;
  click(ref: string, acceptDialog?: PageDialog | 'any'): Promise<ActionResult>;
  type(ref: string, text: string, pressEnter: boolean, acceptDialog?: PageDialog | 'any'): Promise<ActionResult>;
  clickAt(x: number, y: number, text: string | null): Promise<ActionResult>;
  drag(from: { x: number; y: number }, to: { x: number; y: number }): Promise<ActionResult>;
  scroll(x: number, y: number, steps: number): Promise<string>;
}

export const BROWSER_PAGES = Symbol('BROWSER_PAGES');

export interface BrowserPages {
  forRun(run: RunContext): BrowserPage;
  summary(runId: string): { sessionId: string; siteHost: string; replayIds: string[] } | null;
  endRun(runId: string, keepBrowser: boolean): Promise<void>;
  endConversation(conversationId: string): Promise<void>;
  deleteAll(): Promise<void>;
}

export type QuestionKind =
  'approve_action' | 'confirm_site' | 'login_method' | 'fill_login' | 'save_login' | 'use_live_view' | 'ask_user';

export interface NewQuestion {
  kind: QuestionKind;
  text: string;
  options: { id: string; label: string; recommended?: boolean }[];
  allowsText?: boolean;
  link?: () => Promise<{ url: string; expiresAt: string }>;
  answeredBy?: Promise<string>;
}

export interface UserAnswer {
  optionId: string;
  text?: string;
}

export class QuestionExpiredError extends Error {}

export const USER_QUESTIONS = Symbol('USER_QUESTIONS');

export interface UserQuestions {
  ask(run: RunContext, question: NewQuestion): Promise<UserAnswer>;
}

export const RUN_EVENTS = Symbol('RUN_EVENTS');

export interface RunEvents {
  step(run: RunContext, text: string): Promise<void>;
  notice(run: RunContext, text: string): Promise<void>;
  image(run: RunContext, pngBase64: string, caption: string): Promise<void>;
  observe(
    run: RunContext,
    host: string,
    symptom: 'captcha' | 'access_denied' | 'rate_limited' | 'other',
  ): Promise<void>;
}

export interface SiteMatch {
  name: string;
  url: string;
  loginUrl: string | null;
  category: string;
  notes: string;
  confirmed: boolean;
}

export const SITE_DIRECTORY = Symbol('SITE_DIRECTORY');

export interface SiteDirectory {
  find(userId: string, name: string, requestText: string): Promise<SiteMatch[]>;
  isApproved(userId: string, host: string): Promise<boolean>;
  remember(userId: string, site: { name: string; url: string }): Promise<void>;
}

export type LoginStatus =
  | 'submitted'
  | 'still_on_login_page'
  | 'done_in_live_view'
  | 'user_forgot_login'
  | 'user_cancelled'
  | 'login_host_not_approved'
  | 'login_page_not_secure'
  | 'password_field_not_found'
  | 'login_tries_used_up'
  | 'unknown';

export interface LoginRequest {
  usernameRef: string | null;
  passwordRef: string | null;
  submitRef: string | null;
  methods: string[];
}

export const LOGIN_DESK = Symbol('LOGIN_DESK');

export interface LoginDesk {
  willUseKeptLogin(run: RunContext, request: LoginRequest): Promise<boolean>;
  logIn(run: RunContext, request: LoginRequest): Promise<LoginStatus>;
  confirmLogin(run: RunContext, signedIn: boolean): Promise<void>;
  handOver(run: RunContext, request: string): Promise<'done' | 'cancelled'>;
  endRun(runId: string): Promise<void>;
}
