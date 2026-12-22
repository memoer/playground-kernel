import type { RunContext } from '@/application/service/run/run-context.js';
import type { NewQuestion, UserAnswer, UserQuestions } from './collaborators.js';

export class QuestionClock implements UserQuestions {
  private readonly waited = new Map<string, number>();

  public constructor(private readonly inner: UserQuestions) {}

  public async ask(run: RunContext, question: NewQuestion): Promise<UserAnswer> {
    const startedAt = Date.now();
    try {
      return await this.inner.ask(run, question);
    } finally {
      this.waited.set(run.runId, this.waitedMs(run.runId) + Date.now() - startedAt);
    }
  }

  public waitedMs(runId: string): number {
    return this.waited.get(runId) ?? 0;
  }

  public forget(runId: string): void {
    this.waited.delete(runId);
  }
}
