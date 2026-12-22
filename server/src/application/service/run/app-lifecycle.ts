import { Inject, Injectable, Logger } from '@nestjs/common';
import type { OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import { BROWSER_PAGES, type BrowserPages } from '@/application/port/outbound/browser-page.port.js';
import { AgentTextBook } from '@/application/service/agent/agent-text-book.js';
import { QuestionDesk } from '@/application/service/conversation/question-desk.js';
import { LoginGuide } from '@/application/service/login/login-guide.js';
import { RunRegistry } from './run-registry.js';
import { RunReporter } from './run-reporter.js';
import { ErrorText } from '@/lib/error-text.js';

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
    await this.book.load();
    await this.registry.interruptLeftovers();
    await this.desk.expireLeftovers();

    const sweepMs = 15_000;
    await this.tolerated('deleting the browsers of this app', (signal) => this.pages.deleteAll(signal), sweepMs);
    await this.tolerated('the login sweep', (signal) => this.guide.sweepAtBoot(signal), sweepMs);
    const retryMs = 120_000;
    this.retrying = this.tolerated(
      'retrying unreported runs',
      (signal) => this.reporter.retryUnreported(signal),
      retryMs,
    );
  }

  public async onModuleDestroy(): Promise<void> {
    this.shutdown.abort();
    await this.retrying;
    try {
      await this.registry.abortAll();
    } catch (error) {
      this.logger.warn(`ending the live runs failed: ${ErrorText.of(error)}`);
    }
    await this.pages.deleteAll();
  }

  private async tolerated(
    step: string,
    action: (signal: AbortSignal) => Promise<unknown>,
    limitMs: number,
  ): Promise<void> {
    const deadline = new AbortController();
    const timer = setTimeout(() => deadline.abort(), limitMs);
    try {
      await action(AbortSignal.any([deadline.signal, this.shutdown.signal]));
      if (deadline.signal.aborted) {
        this.logger.warn(`${step} did not finish in ${limitMs} ms; going on`);
      }
    } catch (error) {
      this.logger.warn(`${step} failed: ${ErrorText.of(error)}`);
    } finally {
      clearTimeout(timer);
    }
  }
}
