import type { RunContext } from '@/application/service/run/run-context.js';

export const BROWSER_PAGES = Symbol('BROWSER_PAGES');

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

export interface ScreenPoint {
  x: number;
  y: number;
}

export interface BrowserPage {
  open(url: string): Promise<PageView>;
  currentUrl(): Promise<string>;
  read(part: number): Promise<PageView>;
  look(): Promise<string>;
  inspect(ref: string): Promise<ElementFacts | null>;
  inspectAt(x: number, y: number): Promise<ElementFacts | null>;
  click(ref: string, acceptDialog?: PageDialog | 'any'): Promise<ActionResult>;
  type(ref: string, text: string, pressEnter: boolean, acceptDialog?: PageDialog | 'any'): Promise<ActionResult>;
  clickAt(x: number, y: number, text: string | null): Promise<ActionResult>;
  drag(from: ScreenPoint, to: ScreenPoint): Promise<ActionResult>;
  scroll(x: number, y: number, steps: number): Promise<string>;
}

export interface TemporaryLink {
  url: string;
  expiresAt: string;
}

export interface BrowserSummary {
  sessionId: string;
  siteHost: string;
  replayIds: string[];
}

export interface BrowserPages {
  forRun(run: RunContext): BrowserPage;
  liveViewLink(run: RunContext): Promise<TemporaryLink>;
  pauseReplay(runId: string): Promise<void>;
  resumeReplay(runId: string): Promise<void>;
  summary(runId: string): BrowserSummary | null;
  endRun(runId: string, keepBrowser: boolean, signal?: AbortSignal): Promise<void>;
  endConversation(conversationId: string): Promise<void>;
  deleteForUser(userId: string): Promise<void>;
  deleteProfile(userId: string): Promise<void>;
  deleteAll(signal?: AbortSignal): Promise<void>;
}

export class BrowserRestartedError extends Error {}

export class SecretOnPageError extends Error {
  public readonly code = 'SECRET_ON_PAGE';

  public constructor() {
    super('SECRET_ON_PAGE');
  }
}

export class PageReadError extends Error {
  public constructor(
    public readonly code: 'page_error' | 'page_timeout' | 'connection_lost' | 'browser_gone',
    options?: ErrorOptions,
  ) {
    super(code, options);
  }
}
