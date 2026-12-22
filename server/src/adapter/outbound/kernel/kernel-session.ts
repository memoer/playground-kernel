import type Kernel from '@onkernel/sdk';
import type { BrowserSession, CodeResult } from '@/adapter/outbound/browser/browser-driver.js';
import type { ScreenPoint, TemporaryLink } from '@/application/port/outbound/browser-page.port.js';
import { KernelComputer } from './kernel-computer.js';
import { KernelErrorTranslator } from './kernel-error-translator.js';
import { KernelLiveView } from './kernel-live-view.js';
import { KernelPlaywright } from './kernel-playwright.js';
import { KernelReplays } from './kernel-replays.js';

export class KernelSession implements BrowserSession {
  private readonly playwright: KernelPlaywright;
  private readonly computer: KernelComputer;
  private readonly liveView: KernelLiveView;
  private readonly replays: KernelReplays;

  public constructor(
    private readonly client: Kernel,
    public readonly sessionId: string,
  ) {
    this.playwright = new KernelPlaywright(client, sessionId);
    this.computer = new KernelComputer(client, sessionId, this.playwright);
    this.liveView = new KernelLiveView(client, sessionId);
    this.replays = new KernelReplays(client, sessionId);
  }

  public execute(code: string, options?: { repeatable?: boolean; signal?: AbortSignal }): Promise<CodeResult> {
    return this.playwright.execute(code, options);
  }

  public clickMouse(x: number, y: number, signal?: AbortSignal): Promise<CodeResult> {
    return this.computer.clickMouse(x, y, signal);
  }

  public dragMouse(from: ScreenPoint, to: ScreenPoint, signal?: AbortSignal): Promise<CodeResult> {
    return this.computer.dragMouse(from, to, signal);
  }

  public scrollMouse(x: number, y: number, steps: number, signal?: AbortSignal): Promise<CodeResult> {
    return this.computer.scrollMouse(x, y, steps, signal);
  }

  public typeText(text: string, signal?: AbortSignal): Promise<CodeResult> {
    return this.computer.typeText(text, signal);
  }

  public liveViewLink(signal?: AbortSignal): Promise<TemporaryLink> {
    return this.liveView.createLink(signal);
  }

  public startReplay(signal?: AbortSignal): Promise<string> {
    return this.replays.start(signal);
  }

  public stopReplay(replayId: string, signal?: AbortSignal): Promise<void> {
    return this.replays.stop(replayId, signal);
  }

  public delete(signal?: AbortSignal): Promise<void> {
    return KernelErrorTranslator.ignoreNotFound(this.client.browsers.deleteByID(this.sessionId, { signal }));
  }
}
