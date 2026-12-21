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
    await this.book.load();
    await this.registry.interruptLeftovers();
    await this.desk.expireLeftovers();
    await this.tolerated('deleting the browsers of this app', () => this.pages.deleteAll(), sweepMs);
    await this.tolerated('the login sweep', () => this.guide.sweepAtBoot(), sweepMs);
    void this.tolerated('retrying unreported runs', () => this.reporter.retryUnreported());
  }

  public async onModuleDestroy(): Promise<void> {
    const runsEndMs = 3_000;
    await this.tolerated('ending the live runs', () => this.registry.abortAll(), runsEndMs);
    await this.pages.deleteAll();
  }

  private async tolerated(step: string, action: () => Promise<unknown>, limitMs?: number): Promise<void> {
    let timer: NodeJS.Timeout | undefined;
    try {
      const attempt = action();
      attempt.catch(() => undefined);
      const waiting =
        limitMs === undefined ? [attempt] : [attempt, this.after(limitMs, (timeout) => (timer = timeout))];
      const outcome = await Promise.race(waiting);
      if (outcome === 'timeout') {
        this.logger.warn(`${step} did not finish in ${limitMs} ms; going on`);
      }
    } catch (error) {
      this.logger.warn(
        `${step} failed: ${error instanceof Error ? `${error.name}: ${error.message}` : 'unexpected error'}`,
      );
    } finally {
      clearTimeout(timer);
    }
  }

  private after(ms: number, keep: (timer: NodeJS.Timeout) => void): Promise<'timeout'> {
    return new Promise((resolve) => keep(setTimeout(() => resolve('timeout'), ms)));
  }
}
