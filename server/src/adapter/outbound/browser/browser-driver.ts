import type { ScreenPoint, TemporaryLink } from '@/application/port/outbound/browser-page.port.js';

export type CodeResult =
  | { ok: true; value: unknown }
  | { ok: false; code: 'page_error' | 'page_timeout' | 'connection_lost' | 'browser_gone' };

export interface BrowserSession {
  readonly sessionId: string;
  readonly signal?: AbortSignal;
  execute(code: string, options?: { repeatable?: boolean; signal?: AbortSignal }): Promise<CodeResult>;
  clickMouse(x: number, y: number, signal?: AbortSignal): Promise<CodeResult>;
  dragMouse(from: ScreenPoint, to: ScreenPoint, signal?: AbortSignal): Promise<CodeResult>;
  scrollMouse(x: number, y: number, steps: number, signal?: AbortSignal): Promise<CodeResult>;
  typeText(text: string, signal?: AbortSignal): Promise<CodeResult>;
  screenshot(signal?: AbortSignal): Promise<string>;
  liveViewLink(signal?: AbortSignal): Promise<TemporaryLink>;
  startReplay(signal?: AbortSignal): Promise<string>;
  stopReplay(replayId: string, signal?: AbortSignal): Promise<void>;
  delete(signal?: AbortSignal): Promise<void>;
}

export const BROWSER_DRIVER = Symbol('BROWSER_DRIVER');

export interface BrowserDriver {
  create(userId: string, signal?: AbortSignal): Promise<BrowserSession>;
  deleteForUser(userId: string, signal?: AbortSignal): Promise<void>;
  deleteAll(signal?: AbortSignal): Promise<void>;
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
  public constructor(
    public readonly code: 'kernel_unavailable' | 'browser_limit',
    options?: ErrorOptions,
  ) {
    super(code, options);
  }
}
