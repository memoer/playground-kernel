import type { BrowserSession, CodeResult } from '@/adapter/outbound/browser/browser-driver.js';
import type { ScreenPoint, TemporaryLink } from '@/application/port/outbound/browser-page.port.js';

export class WatchedSession implements BrowserSession {
  public lost = false;
  public signal: AbortSignal | undefined;

  public constructor(private readonly inner: BrowserSession) {}

  public get sessionId(): string {
    return this.inner.sessionId;
  }

  public execute(code: string, options?: { repeatable?: boolean }): Promise<CodeResult> {
    return this.watch(this.inner.execute(code, { ...options, signal: this.signal }));
  }

  public clickMouse(x: number, y: number): Promise<CodeResult> {
    return this.watch(this.inner.clickMouse(x, y, this.signal));
  }

  public dragMouse(from: ScreenPoint, to: ScreenPoint): Promise<CodeResult> {
    return this.watch(this.inner.dragMouse(from, to, this.signal));
  }

  public scrollMouse(x: number, y: number, steps: number): Promise<CodeResult> {
    return this.watch(this.inner.scrollMouse(x, y, steps, this.signal));
  }

  public typeText(text: string): Promise<CodeResult> {
    return this.watch(this.inner.typeText(text, this.signal));
  }

  public liveViewLink(): Promise<TemporaryLink> {
    return this.inner.liveViewLink(this.signal);
  }

  public startReplay(): Promise<string> {
    return this.inner.startReplay(this.signal);
  }

  public stopReplay(replayId: string, signal?: AbortSignal): Promise<void> {
    return this.inner.stopReplay(replayId, signal);
  }

  public delete(signal?: AbortSignal): Promise<void> {
    return this.inner.delete(signal);
  }

  private async watch(call: Promise<CodeResult>): Promise<CodeResult> {
    const result = await call;
    if (!result.ok && result.code === 'browser_gone') {
      this.lost = true;
    }
    return result;
  }
}
