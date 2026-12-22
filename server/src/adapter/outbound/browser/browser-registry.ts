import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  BROWSER_DRIVER,
  BrowserUnavailableError,
  type ActiveBrowser,
  type ActiveBrowsers,
  type BrowserDriver,
} from '@/adapter/outbound/browser/browser-driver.js';
import { PageOperator } from '@/adapter/outbound/browser/page-operator.js';
import { PageReader } from '@/adapter/outbound/browser/page-reader.js';
import { RunPage, type Act, type Entry } from '@/adapter/outbound/browser/run-page.js';
import { WatchedSession } from '@/adapter/outbound/browser/watched-session.js';
import type {
  BrowserPage,
  BrowserPages,
  BrowserSummary,
  TemporaryLink,
} from '@/application/port/outbound/browser-page.port.js';
import { BrowserRestartedError } from '@/application/port/outbound/browser-restarted-error.js';
import { RunCancelledError } from '@/application/service/run/run-cancelled-error.js';
import { RunFailedError } from '@/application/service/run/run-failed-error.js';
import type { RunContext } from '@/application/service/run/run-context.js';
import { SETTINGS, type Settings } from '@/settings.js';
import { ErrorText } from '@/lib/error-text.js';

interface RunState {
  readonly run: RunContext;
  readonly page: BrowserPage;
  entry: Entry | null;
  sessionId: string | null;
  siteHost: string;
  restarts: number;
  opened: boolean;
  paused: boolean;
  ended: boolean;
  replayId: string | null;
  readonly replayIds: string[];
}

@Injectable()
export class BrowserRegistry implements BrowserPages, ActiveBrowsers {
  private readonly logger = new Logger(BrowserRegistry.name);
  private readonly entries = new Map<string, Entry>();
  private readonly runs = new Map<string, RunState>();
  private readonly tails = new Map<string, Promise<unknown>>();
  private readonly undeleted = new Set<string>();

  public constructor(
    @Inject(BROWSER_DRIVER) private readonly driver: BrowserDriver,
    @Inject(SETTINGS) private readonly settings: Settings,
  ) {}

  public forRun(run: RunContext): BrowserPage {
    this.register(run);
    return this.stateOf(run).page;
  }

  public async liveViewLink(run: RunContext): Promise<TemporaryLink> {
    this.register(run);
    const state = this.stateOf(run);
    return this.actFor(state)(async (entry) => {
      await this.pauseReplay(run.runId);
      return entry.session.liveViewLink();
    });
  }

  public async pauseReplay(runId: string): Promise<void> {
    const state = this.runs.get(runId);
    if (!state) {
      return;
    }
    state.paused = true;
    await this.stopReplay(state);
  }

  public async resumeReplay(runId: string): Promise<void> {
    const state = this.runs.get(runId);
    if (!state) {
      return;
    }
    state.paused = false;
    await this.startReplay(state);
  }

  public summary(runId: string): BrowserSummary | null {
    const state = this.runs.get(runId);
    if (!state?.sessionId) {
      return null;
    }
    return { sessionId: state.sessionId, siteHost: state.siteHost, replayIds: [...state.replayIds] };
  }

  public async endRun(runId: string, keepBrowser: boolean, signal?: AbortSignal): Promise<void> {
    const state = this.runs.get(runId);
    if (!state || state.ended) {
      return;
    }
    state.ended = true;
    await this.stopReplay(state, signal);
    const entry = state.entry;
    if (entry && !keepBrowser) {
      await this.serialize(entry.userId, () => this.discard(entry, signal), signal);
    }
  }

  public async endConversation(conversationId: string): Promise<void> {
    const doomed = [...this.entries.values()].filter((entry) => entry.conversationId === conversationId);
    await Promise.all(doomed.map((entry) => this.serialize(entry.userId, () => this.discard(entry))));
  }

  public async deleteForUser(userId: string): Promise<void> {
    const entry = this.entries.get(userId);
    if (entry) {
      entry.deleted = true;
      this.entries.delete(userId);
    }
    try {
      await this.driver.deleteForUser(userId);
    } catch (error) {
      this.undeleted.add(userId);
      throw error;
    }
    this.undeleted.delete(userId);
  }

  public deleteProfile(userId: string): Promise<void> {
    return this.driver.deleteProfile(userId);
  }

  public async deleteAll(caller?: AbortSignal): Promise<void> {
    for (const entry of this.entries.values()) {
      entry.deleted = true;
    }
    this.entries.clear();
    this.undeleted.clear();

    const deleteAllMs = 10_000;
    const deadline = new AbortController();
    const timer = setTimeout(() => deadline.abort(), deleteAllMs);
    try {
      await this.driver.deleteAll(caller ? AbortSignal.any([deadline.signal, caller]) : deadline.signal);
    } catch (error) {
      const reason = deadline.signal.aborted ? 'did not finish in time' : 'failed';
      this.logger.warn(`Deleting all browsers ${reason}: ${ErrorText.of(error)}`);
    } finally {
      clearTimeout(timer);
    }
  }

  public activeFor(runId: string): ActiveBrowser | null {
    const state = this.runs.get(runId);
    const entry = state?.entry;
    if (!state || state.ended || !entry || entry.deleted) {
      return null;
    }
    return {
      session: entry.session,
      gate: entry.reader,
      delete: () => this.serialize(entry.userId, () => this.discard(entry)),
    };
  }

  private static asRunFailure(error: unknown): unknown {
    return error instanceof BrowserUnavailableError ? new RunFailedError(error.code, { cause: error }) : error;
  }

  private register(run: RunContext): void {
    if (this.runs.has(run.runId)) {
      return;
    }
    const keptRuns = 200;
    for (const [runId, state] of this.runs) {
      if (this.runs.size < keptRuns) {
        break;
      }
      if (state.ended) {
        this.runs.delete(runId);
      }
    }
    const state: RunState = {
      run,
      page: new RunPage(
        (call) => this.actFor(state)(call),
        (entry, url) => this.afterOpen(state, entry, url),
      ),
      entry: null,
      sessionId: null,
      siteHost: '',
      restarts: 0,
      opened: false,
      paused: false,
      ended: false,
      replayId: null,
      replayIds: [],
    };
    this.runs.set(run.runId, state);
  }

  private stateOf(run: RunContext): RunState {
    const state = this.runs.get(run.runId);
    if (state === undefined) {
      throw new Error(`run ${run.runId} has no browser state`);
    }
    return state;
  }

  private actFor(state: RunState): Act {
    return async <T>(call: (entry: Entry) => Promise<T>): Promise<T> => {
      if (state.run.signal.aborted) {
        throw new RunCancelledError();
      }
      const entry = await this.entryFor(state);
      entry.session.signal = state.run.signal;
      let result: T;
      try {
        result = await call(entry);
      } catch (error) {
        if (this.isCancelled(state, entry)) {
          throw new RunCancelledError('The run was cancelled during a browser call', { cause: error });
        }
        await this.replaceIfLost(state, entry);
        throw BrowserRegistry.asRunFailure(error);
      }
      if (this.isCancelled(state, entry)) {
        throw new RunCancelledError();
      }
      await this.replaceIfLost(state, entry);
      return result;
    };
  }

  private isCancelled(state: RunState, entry: Entry): boolean {
    return entry.deleted || state.run.signal.aborted;
  }

  private async replaceIfLost(state: RunState, entry: Entry): Promise<void> {
    if (entry.session.lost) {
      await this.replaceLost(state, entry);
    }
  }

  private async replaceLost(state: RunState, lost: Entry): Promise<never> {
    await this.serialize(lost.userId, () => this.discard(lost));
    state.entry = null;
    state.opened = false;
    state.replayId = null;
    if (state.restarts >= 1) {
      throw new RunFailedError('kernel_unavailable');
    }
    state.restarts += 1;
    await this.entryFor(state);
    throw new BrowserRestartedError('The browser was lost and has been replaced');
  }

  private async entryFor(state: RunState): Promise<Entry> {
    if (state.entry) {
      if (state.entry.deleted) {
        throw new RunCancelledError();
      }
      return state.entry;
    }
    const { userId, conversationId } = state.run;
    try {
      const entry = await this.serialize(userId, async () => {
        const current = this.entries.get(userId);
        if (current && current.conversationId === conversationId) {
          return current;
        }
        if (current) {
          await this.discard(current);
        }
        if (this.undeleted.has(userId)) {
          await this.driver.deleteForUser(userId, state.run.signal);
          this.undeleted.delete(userId);
        }
        const session = new WatchedSession(await this.driver.create(userId, state.run.signal));
        const reader = new PageReader(session);
        const created: Entry = {
          userId,
          conversationId,
          session,
          reader,
          operator: new PageOperator(session, reader),
          deleted: false,
        };
        this.entries.set(userId, created);
        return created;
      });
      state.entry = entry;
      state.sessionId = entry.session.sessionId;
      return entry;
    } catch (error) {
      if (state.run.signal.aborted) {
        throw new RunCancelledError('The run was cancelled while its browser was being made', { cause: error });
      }
      throw BrowserRegistry.asRunFailure(error);
    }
  }

  private async discard(entry: Entry, signal?: AbortSignal): Promise<void> {
    entry.deleted = true;
    if (this.entries.get(entry.userId) === entry) {
      this.entries.delete(entry.userId);
    }
    try {
      await entry.session.delete(signal);
    } catch (error) {
      this.undeleted.add(entry.userId);
      this.logger.warn(
        `Deleting browser ${entry.session.sessionId} of user ${entry.userId} failed: ${ErrorText.of(error)}`,
      );
    }
  }

  private serialize<T>(userId: string, work: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    const previous = this.tails.get(userId) ?? Promise.resolve();
    const next = previous.then(() => {
      signal?.throwIfAborted();
      return work();
    });
    this.tails.set(
      userId,
      next.then(
        () => undefined,
        () => undefined,
      ),
    );
    return next;
  }

  private async afterOpen(state: RunState, entry: Entry, url: string): Promise<void> {
    if (state.siteHost === '') {
      state.siteHost = URL.parse(url)?.host ?? '';
    }
    if (!state.opened) {
      state.opened = true;
      await this.startReplay(state, entry);
    }
  }

  private async startReplay(state: RunState, entry: Entry | null = state.entry): Promise<void> {
    if (
      this.settings.appEnv !== 'staging' ||
      !state.opened ||
      state.paused ||
      state.replayId ||
      !entry ||
      entry.deleted
    ) {
      return;
    }
    try {
      const replayId = await entry.session.startReplay();
      state.replayId = replayId;
      state.replayIds.push(replayId);
    } catch (error) {
      this.logger.warn(
        `Starting a replay of run ${state.run.runId} (browser ${entry.session.sessionId}) failed: ${ErrorText.of(error)}`,
      );
    }
  }

  private async stopReplay(state: RunState, signal?: AbortSignal): Promise<void> {
    const replayId = state.replayId;
    const entry = state.entry;
    if (!replayId || !entry) {
      return;
    }
    state.replayId = null;
    try {
      await entry.session.stopReplay(replayId, signal);
    } catch (error) {
      this.logger.warn(
        `Stopping replay ${replayId} of run ${state.run.runId} (browser ${entry.session.sessionId}) failed: ${ErrorText.of(error)}`,
      );
    }
  }
}
