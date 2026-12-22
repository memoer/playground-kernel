import { randomUUID } from 'node:crypto';
import { Inject, Injectable, Logger } from '@nestjs/common';
import type { TemporaryLink } from '@/application/port/outbound/browser-page.port.js';
import { QUESTION_PORT, type QuestionPort, type QuestionRow } from '@/application/port/outbound/question.port.js';
import { RUN_PORT, type RunPort } from '@/application/port/outbound/run.port.js';
import { CLOCK, type Clock } from '@/lib/korea-date.js';
import {
  QuestionExpiredError,
  type NewQuestion,
  type QuestionKind,
  type QuestionOption,
  type UserAnswer,
  type UserQuestions,
} from '../agent/collaborators.js';
import { RunCancelledError, type RunContext } from '../run/run-context.js';
import { EventLog } from './event-log.js';

export class QuestionNotFoundError extends Error {}
export class QuestionLinkNotFoundError extends QuestionNotFoundError {}
export class QuestionAlreadyAnsweredError extends Error {}
export class InvalidAnswerError extends Error {}

interface QuestionPayload {
  id: string;
  runId: string;
  kind: QuestionKind;
  text: string;
  options: QuestionOption[];
  allowsText: boolean;
  hasLink: boolean;
  expiresAt: string;
}

interface OpenQuestion {
  id: string;
  kind: QuestionKind;
  runId: string;
  conversationId: string;
  userId: string;
  makeLink?: () => Promise<TemporaryLink>;
  cachedLink?: Promise<TemporaryLink>;
  timer?: NodeJS.Timeout;
  onAbort: () => void;
  signal: AbortSignal;
  resolve: (answer: UserAnswer) => void;
  reject: (error: unknown) => void;
}

@Injectable()
export class QuestionDesk implements UserQuestions {
  private readonly logger = new Logger(QuestionDesk.name);
  private readonly open = new Map<string, OpenQuestion>();

  public constructor(
    @Inject(QUESTION_PORT) private readonly questions: QuestionPort,
    @Inject(RUN_PORT) private readonly runs: RunPort,
    private readonly log: EventLog,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  public async ask(run: RunContext, question: NewQuestion): Promise<UserAnswer> {
    if (run.signal.aborted) {
      throw new RunCancelledError();
    }
    const lifeMs = 10 * 60 * 1000;
    const id = randomUUID();
    const expiresAt = new Date(this.clock().getTime() + lifeMs);
    const payload: QuestionPayload = {
      id,
      runId: run.runId,
      kind: question.kind,
      text: question.text,
      options: question.options,
      allowsText: question.allowsText ?? false,
      hasLink: question.link !== undefined,
      expiresAt: expiresAt.toISOString(),
    };
    await this.questions.insert({ id, runId: run.runId, kind: question.kind, payload, expiresAt });
    if (run.signal.aborted) {
      await this.questions.updateToClosed(id, 'cancelled');
      throw new RunCancelledError();
    }

    let entry!: OpenQuestion;
    const waiting = new Promise<UserAnswer>((resolve, reject) => {
      entry = {
        id,
        kind: question.kind,
        runId: run.runId,
        conversationId: run.conversationId,
        userId: run.userId,
        makeLink: question.link,
        signal: run.signal,
        onAbort: () => void this.closeOrFail(entry, 'cancelled'),
        resolve,
        reject,
      };
    });
    waiting.catch(() => undefined);
    this.open.set(id, entry);
    entry.timer = setTimeout(() => void this.closeOrFail(entry, 'expired'), lifeMs);
    run.signal.addEventListener('abort', entry.onAbort, { once: true });

    try {
      await this.runs.updateStatus(run.runId, 'waiting_for_user');
      await this.log.append(run.conversationId, 'question_asked', { question: payload });
    } catch (error) {
      this.release(entry);
      await this.questions.updateToClosed(id, 'cancelled').catch((closeError: unknown) => {
        this.logger.warn(
          `question ${id} could not be closed after it failed to open: ${QuestionDesk.describe(closeError)}`,
        );
      });
      throw error;
    }

    question.answeredBy?.then(
      (optionId) => this.acceptFromSource(entry, { optionId }),
      (sourceError: unknown) => {
        this.logger.warn(`the source of question ${id} failed: ${QuestionDesk.describe(sourceError)}`);
      },
    );
    return waiting;
  }

  public async answer(userId: string, conversationId: string, questionId: string, answer: UserAnswer): Promise<void> {
    const row = await this.questions.findById(questionId);
    if (!row || row.userId !== userId || row.conversationId !== conversationId) {
      throw new QuestionNotFoundError();
    }
    const given = this.validate(row, answer);
    if (row.status === 'answered') {
      this.checkSameAnswer(row, given);
      return;
    }
    if (row.status === 'expired') {
      throw new QuestionExpiredError();
    }
    if (row.status === 'cancelled') {
      throw new QuestionNotFoundError();
    }
    const entry = this.open.get(questionId);
    if (!entry) {
      await this.questions.updateToClosed(questionId, 'cancelled');
      throw new QuestionNotFoundError();
    }
    if (this.clock().getTime() >= row.expiresAt.getTime()) {
      await this.close(entry, 'expired');
      throw new QuestionExpiredError();
    }
    if (await this.questions.updateToAnswered(questionId, given)) {
      await this.finish(entry, { questionId, status: 'answered', optionId: given.optionId }, true, () =>
        entry.resolve(given),
      );
      return;
    }
    await this.answer(userId, conversationId, questionId, answer);
  }

  public async link(userId: string, conversationId: string, questionId: string): Promise<TemporaryLink> {
    const entry = this.open.get(questionId);
    if (!entry) {
      const row = await this.questions.findById(questionId);
      if (!row || row.userId !== userId || row.conversationId !== conversationId) {
        throw new QuestionNotFoundError();
      }
      throw new QuestionLinkNotFoundError();
    }
    if (entry.userId !== userId || entry.conversationId !== conversationId) {
      throw new QuestionNotFoundError();
    }
    const makeLink = entry.makeLink;
    if (!makeLink) {
      throw new QuestionLinkNotFoundError();
    }
    const cached = await entry.cachedLink?.catch(() => undefined);
    if (cached && Date.parse(cached.expiresAt) > this.clock().getTime()) {
      return cached;
    }
    const made = makeLink();
    entry.cachedLink = made;
    try {
      return await made;
    } catch (error) {
      entry.cachedLink = undefined;
      throw error;
    }
  }

  public async expireLeftovers(): Promise<void> {
    const leftovers = await this.questions.findAllPending();
    for (const row of leftovers) {
      if (await this.questions.updateToClosed(row.id, 'expired')) {
        await this.log.append(row.conversationId, 'question_closed', { questionId: row.id, status: 'expired' });
      }
    }
  }

  public async cancelForRun(runId: string): Promise<void> {
    const entries = [...this.open.values()].filter((entry) => entry.runId === runId);
    await Promise.all(entries.map((entry) => this.closeOrFail(entry, 'cancelled')));
  }

  private validate(row: QuestionRow, answer: UserAnswer): UserAnswer {
    const payload = row.payload as QuestionPayload;
    if (!payload.options.some((option) => option.id === answer.optionId)) {
      throw new InvalidAnswerError(`option ${answer.optionId} is not offered`);
    }
    if (answer.text === undefined) {
      if (answer.optionId === 'text') {
        throw new InvalidAnswerError('text is required');
      }
      return { optionId: answer.optionId };
    }
    const text = answer.text.trim();
    if (!payload.allowsText) {
      throw new InvalidAnswerError('this question takes no text');
    }
    if (text.length === 0) {
      throw new InvalidAnswerError('text is empty');
    }
    return { optionId: answer.optionId, text };
  }

  private checkSameAnswer(row: QuestionRow, given: UserAnswer): void {
    const stored = row.answer as UserAnswer | null;
    if (stored?.optionId !== given.optionId || stored.text !== given.text) {
      throw new QuestionAlreadyAnsweredError();
    }
  }

  private async acceptFromSource(entry: OpenQuestion, answer: UserAnswer): Promise<void> {
    try {
      if (await this.questions.updateToAnswered(entry.id, answer)) {
        await this.finish(entry, { questionId: entry.id, status: 'answered', optionId: answer.optionId }, true, () =>
          entry.resolve(answer),
        );
      }
    } catch (error) {
      this.logger.error(`question ${entry.id} could not take the answer of its source`, error);
    }
  }

  private async close(entry: OpenQuestion, status: 'expired' | 'cancelled'): Promise<void> {
    if (!(await this.questions.updateToClosed(entry.id, status))) {
      return;
    }
    const settle = (): void => {
      if (status === 'cancelled') {
        entry.reject(new RunCancelledError());
      } else if (entry.kind === 'save_login') {
        entry.resolve({ optionId: 'discard' });
      } else {
        entry.reject(new QuestionExpiredError());
      }
    };
    await this.finish(entry, { questionId: entry.id, status }, status === 'expired', settle);
  }

  private async closeOrFail(entry: OpenQuestion, status: 'expired' | 'cancelled'): Promise<void> {
    try {
      await this.close(entry, status);
    } catch (error) {
      this.logger.error(`question ${entry.id} could not be closed as ${status}`, error);
      this.release(entry);
      entry.reject(error);
    }
  }

  private async finish(
    entry: OpenQuestion,
    closed: { questionId: string; status: string; optionId?: string },
    backToRunning: boolean,
    settle: () => void,
  ): Promise<void> {
    this.release(entry);
    try {
      if (backToRunning) {
        await this.runs.updateStatus(entry.runId, 'running');
      }
      await this.log.append(entry.conversationId, 'question_closed', closed);
    } finally {
      settle();
    }
  }

  private release(entry: OpenQuestion): void {
    this.open.delete(entry.id);
    clearTimeout(entry.timer);
    entry.signal.removeEventListener('abort', entry.onAbort);
  }

  private static describe(error: unknown): string {
    return error instanceof Error ? `${error.name}: ${error.message}` : `non-error thrown (${typeof error})`;
  }
}
