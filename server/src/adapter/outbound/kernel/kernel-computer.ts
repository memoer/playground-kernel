import type Kernel from '@onkernel/sdk';
import { z } from 'zod';
import type { CodeResult } from '@/adapter/outbound/browser/browser-driver.js';
import { RemoteValue } from '@/adapter/outbound/browser/remote-value.js';
import type { ScreenPoint } from '@/application/port/outbound/browser-page.port.js';
import { KernelErrorTranslator } from './kernel-error-translator.js';
import type { KernelPlaywright } from './kernel-playwright.js';

const screenOffsetSchema = z.object({ x: z.number().transform(Math.round), y: z.number().transform(Math.round) });

export class KernelComputer {
  public constructor(
    private readonly client: Kernel,
    private readonly sessionId: string,
    private readonly playwright: KernelPlaywright,
  ) {}

  public clickMouse(x: number, y: number, signal?: AbortSignal): Promise<CodeResult> {
    return this.atScreenOffset(signal, (offset) => {
      const point = { x: x + offset.x, y: y + offset.y };
      return this.client.browsers.computer.clickMouse(this.sessionId, point, KernelComputer.sendOnce(signal));
    });
  }

  public dragMouse(from: ScreenPoint, to: ScreenPoint, signal?: AbortSignal): Promise<CodeResult> {
    return this.atScreenOffset(signal, (offset) => {
      const path = [from, to].map((point) => [point.x + offset.x, point.y + offset.y]);
      return this.client.browsers.computer.dragMouse(this.sessionId, { path }, KernelComputer.sendOnce(signal));
    });
  }

  public scrollMouse(x: number, y: number, steps: number, signal?: AbortSignal): Promise<CodeResult> {
    return this.atScreenOffset(signal, (offset) => {
      const scroll = { x: x + offset.x, y: y + offset.y, delta_y: steps };
      return this.client.browsers.computer.scroll(this.sessionId, scroll, KernelComputer.sendOnce(signal));
    });
  }

  public typeText(text: string, signal?: AbortSignal): Promise<CodeResult> {
    return KernelComputer.asResult(() =>
      this.client.browsers.computer.typeText(this.sessionId, { text }, KernelComputer.sendOnce(signal)),
    );
  }

  private async atScreenOffset(
    signal: AbortSignal | undefined,
    send: (offset: ScreenPoint) => Promise<unknown>,
  ): Promise<CodeResult> {
    const measured = await this.playwright.execute(
      `return page.evaluate(() => ({
        x: screenX + (outerWidth - innerWidth) / 2,
        y: screenY + outerHeight - innerHeight,
      }));`,
      { repeatable: true, signal },
    );
    if (!measured.ok) {
      return measured;
    }
    const offset = RemoteValue.parse(screenOffsetSchema, measured.value);
    return KernelComputer.asResult(() => send(offset));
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
