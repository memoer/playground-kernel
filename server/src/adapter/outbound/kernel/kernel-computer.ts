import type Kernel from '@onkernel/sdk';
import type { CodeResult } from '@/adapter/outbound/browser/browser-driver.js';
import type { ScreenPoint } from '@/application/port/outbound/browser-page.port.js';
import { KernelErrorTranslator } from './kernel-error-translator.js';

export class KernelComputer {
  public constructor(
    private readonly client: Kernel,
    private readonly sessionId: string,
  ) {}

  public clickMouse(x: number, y: number, signal?: AbortSignal): Promise<CodeResult> {
    return KernelComputer.asResult(() =>
      this.client.browsers.computer.clickMouse(this.sessionId, { x, y }, KernelComputer.sendOnce(signal)),
    );
  }

  public dragMouse(from: ScreenPoint, to: ScreenPoint, signal?: AbortSignal): Promise<CodeResult> {
    const path = [
      [from.x, from.y],
      [to.x, to.y],
    ];
    return KernelComputer.asResult(() =>
      this.client.browsers.computer.dragMouse(this.sessionId, { path }, KernelComputer.sendOnce(signal)),
    );
  }

  public scrollMouse(x: number, y: number, steps: number, signal?: AbortSignal): Promise<CodeResult> {
    return KernelComputer.asResult(() =>
      this.client.browsers.computer.scroll(this.sessionId, { x, y, delta_y: steps }, KernelComputer.sendOnce(signal)),
    );
  }

  public typeText(text: string, signal?: AbortSignal): Promise<CodeResult> {
    return KernelComputer.asResult(() =>
      this.client.browsers.computer.typeText(this.sessionId, { text }, KernelComputer.sendOnce(signal)),
    );
  }

  private static sendOnce(signal?: AbortSignal): { maxRetries: number; signal: AbortSignal | undefined } {
    return { maxRetries: 0, signal };
  }

  private static async asResult(call: () => Promise<unknown>): Promise<CodeResult> {
    try {
      return { ok: true, value: await call() };
    } catch (error) {
      return KernelErrorTranslator.lostBrowser(error);
    }
  }
}
