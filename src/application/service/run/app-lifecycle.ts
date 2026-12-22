import { Inject, Injectable, Logger } from '@nestjs/common';
import type { OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import { BROWSER_PAGES, type BrowserPages } from '@/application/port/outbound/browser-page.port.js';
import { AgentTextBook } from '../agent/agent-texts.js';
import { QuestionDesk } from '../conversation/question-desk.js';
import { LoginGuide } from '../login/login-guide.js';
import { RunRegistry } from './run-registry.js';
import { RunReporter } from './run-reporter.js';

@Injectable()
export class AppLifecycle implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(AppLifecycle.name);
  private readonly shutdown = new AbortController();
  private retrying: Promise<void> = Promise.resolve();

  public constructor(
    private readonly book: AgentTextBook,
    private readonly registry: RunRegistry,
    private readonly desk: QuestionDesk,
    @Inject(BROWSER_PAGES) private readonly pages: BrowserPages,
    private readonly guide: LoginGuide,
    private readonly reporter: RunReporter,
  ) {}

  public async onApplicationBootstrap(): Promise<void> {
    const sweepMs = 15_000;
    const retryMs = 120_000;
    await this.book.load();
    await this.registry.interruptLeftovers();
    await this.desk.expireLeftovers();
    await this.tolerated('deleting the browsers of this app', (signal) => this.pages.deleteAll(signal), sweepMs);
    await this.tolerated('the login sweep', (signal) => this.guide.sweepAtBoot(signal), sweepMs);
    this.retrying = this.tolerated(
      'retrying unreported runs',
      (signal) => this.reporter.retryUnreported(signal),
      retryMs,
    );
  }

  public async onModuleDestroy(): Promise<void> {
    const runsEndMs = 3_000;
    this.shutdown.abort();
    await this.retrying;
    await this.tolerated('ending the live runs', () => this.registry.abortAll(), runsEndMs);
    await this.pages.deleteAll();
  }

  private async tolerated(
    step: string,
    action: (signal: AbortSignal) => Promise<unknown>,
    limitMs: number,
  ): Promise<void> {
    const deadline = new AbortController();
    const timer = setTimeout(() => deadline.abort(), limitMs);
    const timedOut = new Promise<'timeout'>((resolve) => {
      deadline.signal.addEventListener('abort', () => resolve('timeout'), { once: true });
    });
    try {
      const attempt = action(AbortSignal.any([deadline.signal, this.shutdown.signal]));
      attempt.catch((error: unknown) => {
        if (deadline.signal.aborted) {
          this.logger.warn(`${step} failed after its time ran out: ${AppLifecycle.describe(error)}`);
        }
      });
      const outcome = await Promise.race([attempt, timedOut]);
      if (outcome === 'timeout') {
        this.logger.warn(`${step} did not finish in ${limitMs} ms; going on`);
      }
    } catch (error) {
      this.logger.warn(`${step} failed: ${AppLifecycle.describe(error)}`);
    } finally {
      clearTimeout(timer);
    }
  }

  private static describe(error: unknown): string {
    return error instanceof Error ? `${error.name}: ${error.message}` : 'unexpected error';
  }
}
