import type { ScreenPoint, TemporaryLink } from '@/application/port/outbound/browser-page.port.js';

export type CodeResult =
  | { ok: true; value: unknown }
  | { ok: false; code: 'page_error' | 'page_timeout' | 'connection_lost' | 'browser_gone' };

export interface BrowserSession {
  readonly sessionId: string;
  execute(code: string, options?: { repeatable?: boolean }): Promise<CodeResult>;
  clickMouse(x: number, y: number): Promise<CodeResult>;
  dragMouse(from: ScreenPoint, to: ScreenPoint): Promise<CodeResult>;
  scrollMouse(x: number, y: number, steps: number): Promise<CodeResult>;
  typeText(text: string): Promise<CodeResult>;
  screenshot(): Promise<string>;
  liveViewLink(): Promise<TemporaryLink>;
  startReplay(): Promise<string>;
  stopReplay(replayId: string): Promise<void>;
  delete(): Promise<void>;
}

export const BROWSER_DRIVER = Symbol('BROWSER_DRIVER');

export interface BrowserDriver {
  create(userId: string): Promise<BrowserSession>;
  deleteForUser(userId: string): Promise<void>;
  deleteAll(): Promise<void>;
  deleteProfile(userId: string): Promise<void>;
}

export interface SecretGate {
  lock(): void;
  unlock(): void;
}

export interface ActiveBrowser {
  readonly session: BrowserSession;
  readonly gate: SecretGate;
  delete(): Promise<void>;
}

export const ACTIVE_BROWSERS = Symbol('ACTIVE_BROWSERS');

export interface ActiveBrowsers {
  activeFor(runId: string): ActiveBrowser | null;
}

export class BrowserUnavailableError extends Error {
  public constructor(public readonly code: 'kernel_unavailable' | 'browser_limit') {
    super(code);
  }
}
