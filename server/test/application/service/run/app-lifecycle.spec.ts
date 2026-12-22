import { Logger } from '@nestjs/common';
import type { BrowserPages } from '@/application/port/outbound/browser-page.port.js';
import type { AgentTextBook } from '@/application/service/agent/agent-text-book.js';
import type { QuestionDesk } from '@/application/service/conversation/question-desk.js';
import type { LoginGuide } from '@/application/service/login/login-guide.js';
import { AppLifecycle } from '@/application/service/run/app-lifecycle.js';
import type { RunRegistry } from '@/application/service/run/run-registry.js';
import type { RunReporter } from '@/application/service/run/run-reporter.js';

describe('AppLifecycle', () => {
  let signals: Record<string, AbortSignal | undefined>;
  let deleteAll: (signal?: AbortSignal) => Promise<void>;
  let sweep: (signal?: AbortSignal) => Promise<void>;
  let retry: (signal?: AbortSignal) => Promise<void>;
  let lifecycle: AppLifecycle;
  let warnings: string[];

  const warned = (): string => warnings.join('\n');

  beforeEach(() => {
    signals = {};
    deleteAll = (signal) => {
      signals.deleteAll = signal;
      return Promise.resolve();
    };
    sweep = (signal) => {
      signals.sweep = signal;
      return Promise.resolve();
    };
    retry = (signal) => {
      signals.retry = signal;
      return Promise.resolve();
    };
    warnings = [];
    vi.spyOn(Logger.prototype, 'warn').mockImplementation((message: unknown) => {
      warnings.push(String(message));
    });
    lifecycle = new AppLifecycle(
      { load: () => Promise.resolve() } as unknown as AgentTextBook,
      { interruptLeftovers: () => Promise.resolve(), abortAll: () => Promise.resolve() } as unknown as RunRegistry,
      { expireLeftovers: () => Promise.resolve() } as unknown as QuestionDesk,
      { deleteAll: (signal?: AbortSignal) => deleteAll(signal) } as unknown as BrowserPages,
      { sweepAtBoot: (signal?: AbortSignal) => sweep(signal) } as unknown as LoginGuide,
      { retryUnreported: (signal?: AbortSignal) => retry(signal) } as unknown as RunReporter,
    );
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('[when]:the boot sweep runs past its limit, [then]:the sweep is told to stop, its failure is logged and the boot goes on', async () => {
    vi.useFakeTimers();
    sweep = (signal) => {
      signals.sweep = signal;
      return new Promise<void>((_resolve, reject) =>
        signal?.addEventListener('abort', () => reject(new Error('stopped'))),
      );
    };

    const booting = lifecycle.onApplicationBootstrap();
    await vi.advanceTimersByTimeAsync(15_000);
    await booting;

    expect(signals.sweep?.aborted).toBe(true);
    expect(warned()).toContain('stopped');
  });

  it('[when]:a boot step stops by itself when told to, [then]:the limit is logged and the boot goes on', async () => {
    vi.useFakeTimers();
    deleteAll = (signal) => new Promise<void>((resolve) => signal?.addEventListener('abort', () => resolve()));

    const booting = lifecycle.onApplicationBootstrap();
    await vi.advanceTimersByTimeAsync(15_000);
    await booting;

    expect(warned()).toContain('did not finish in 15000 ms');
  });

  it('[when]:the app shuts down while unreported runs are retried, [then]:the retry is told to stop and shutdown waits for it', async () => {
    let finishRetry!: () => void;
    retry = (signal) => {
      signals.retry = signal;
      return new Promise<void>((resolve) => {
        finishRetry = resolve;
      });
    };
    await lifecycle.onApplicationBootstrap();
    let destroyed = false;

    const destroying = lifecycle.onModuleDestroy().then(() => {
      destroyed = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(signals.retry?.aborted).toBe(true);
    expect(destroyed).toBe(false);
    finishRetry();
    await destroying;
    expect(destroyed).toBe(true);
  });
});
