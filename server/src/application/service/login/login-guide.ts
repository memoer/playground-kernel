import { Inject, Injectable, Logger } from '@nestjs/common';
import { BROWSER_PAGES, type BrowserPages } from '@/application/port/outbound/browser-page.port.js';
import { LOGIN_FORM, type LoginForm, type LoginFormResult } from '@/application/port/outbound/login-form.port.js';
import {
  LOGIN_VAULT,
  VaultUnavailableError,
  type LoginVault,
  type VaultItemState,
} from '@/application/port/outbound/login-vault.port.js';
import {
  SAVED_LOGIN_PORT,
  type SavedLogin,
  type SavedLoginPort,
  type SavedLoginStatus,
} from '@/application/port/outbound/saved-login.port.js';
import { USER_PORT, type UserPort } from '@/application/port/outbound/user.port.js';
import { LoginHost } from '@/domain/vo/login-host.js';
import { CLOCK, type Clock } from '@/lib/korea-date.js';
import {
  RUN_EVENTS,
  SITE_DIRECTORY,
  USER_QUESTIONS,
  type LoginDesk,
  type LoginRequest,
  type LoginStatus,
  type RunEvents,
  type SiteDirectory,
  type UserQuestions,
} from '@/application/service/agent/collaborators.js';
import { RunFailedError } from '@/application/service/run/run-failed-error.js';
import type { RunContext } from '@/application/service/run/run-context.js';
import { ErrorText } from '@/lib/error-text.js';

interface RunState {
  tries: Map<string, number>;
  names: Map<string, string>;
  paused: boolean;
}

interface Attempt {
  run: RunContext;
  request: LoginRequest;
  host: string;
  site: string;
}

@Injectable()
export class LoginGuide implements LoginDesk {
  private static readonly MAX_TRIES = 2;
  private static readonly LEFTOVERS: SavedLoginStatus[] = ['collecting', 'trial', 'deleting'];

  private readonly logger = new Logger(LoginGuide.name);
  private readonly runs = new Map<string, RunState>();

  public constructor(
    @Inject(SAVED_LOGIN_PORT) private readonly logins: SavedLoginPort,
    @Inject(USER_PORT) private readonly users: UserPort,
    @Inject(LOGIN_VAULT) private readonly vault: LoginVault,
    @Inject(LOGIN_FORM) private readonly form: LoginForm,
    @Inject(BROWSER_PAGES) private readonly pages: BrowserPages,
    @Inject(USER_QUESTIONS) private readonly questions: UserQuestions,
    @Inject(RUN_EVENTS) private readonly events: RunEvents,
    @Inject(SITE_DIRECTORY) private readonly directory: SiteDirectory,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  public async willUseKeptLogin(run: RunContext, request: LoginRequest): Promise<boolean> {
    if (request.passwordRef === null) {
      return false;
    }
    const host = LoginHost.fromUrl(await this.pages.forRun(run).currentUrl());
    if (host === null) {
      return false;
    }
    return (await this.logins.findByUserIdAndLoginHost(run.userId, host))?.status === 'kept';
  }

  public async logIn(run: RunContext, request: LoginRequest): Promise<LoginStatus> {
    let status: LoginStatus | undefined;
    try {
      status = await this.guideLogIn(run, request);
      return status;
    } catch (error) {
      throw this.asRunError(error);
    } finally {
      if (status !== 'submitted') {
        await this.resume(run);
      }
    }
  }

  public async confirmLogin(run: RunContext, signedIn: boolean): Promise<void> {
    try {
      const trials = await this.logins.findAllByRunIdAndStatuses(run.runId, ['trial']);
      for (const row of trials) {
        if (signedIn) {
          await this.askToKeep(run, row);
        } else {
          await this.discard(row);
        }
      }
    } catch (error) {
      throw this.asRunError(error);
    } finally {
      await this.resume(run);
    }
  }

  public async handOver(run: RunContext, request: string): Promise<'done' | 'cancelled'> {
    const done = await this.askLiveView(run, run.texts.say('question.live_view_request', { request }));
    return done ? 'done' : 'cancelled';
  }

  public async endRun(runId: string, signal?: AbortSignal): Promise<void> {
    this.runs.delete(runId);
    const rows = await this.logins.findAllByRunIdAndStatuses(runId, LoginGuide.LEFTOVERS);
    const failures = await this.removeAll(rows, signal);
    if (failures.length > 0) {
      throw failures[0];
    }
    signal?.throwIfAborted();
  }

  public async sweepAtBoot(signal?: AbortSignal): Promise<void> {
    await this.removeAll(await this.logins.findAllByStatuses(LoginGuide.LEFTOVERS), signal);
    for (const userId of await this.users.findAllIds()) {
      if (signal?.aborted) {
        return;
      }
      try {
        const hosts = await this.vault.listItemHosts(userId, signal);
        const withRow = new Set((await this.logins.findAllByUserId(userId)).map((row) => row.loginHost));
        for (const host of hosts.filter((candidate) => !withRow.has(candidate))) {
          await this.vault.deleteItem(userId, host, signal);
        }
      } catch (error) {
        this.logger.warn(`vault items of user ${userId} could not be checked: ${ErrorText.of(error)}`);
      }
    }
  }

  private async guideLogIn(run: RunContext, request: LoginRequest): Promise<LoginStatus> {
    const host = LoginHost.fromUrl(await this.pages.forRun(run).currentUrl());
    if (host === null) {
      return 'login_page_not_secure';
    }
    await this.removeLeftoversOfOtherRuns(run);
    const attempt: Attempt = { run, request, host, site: await this.siteName(run, host) };
    if (!(await this.directory.isApproved(run.userId, host))) {
      const answer = await this.questions.ask(run, {
        kind: 'confirm_site',
        text: run.texts.say('question.confirm_login_host', { site: attempt.site, host }),
        options: [
          { id: 'yes', label: run.texts.say('option.yes') },
          { id: 'no', label: run.texts.say('option.no') },
        ],
      });
      if (answer.optionId !== 'yes') {
        return 'login_host_not_approved';
      }
      await this.directory.remember(run.userId, { name: attempt.site, url: `https://${host}/` });
    }
    if ((this.stateOf(run.runId).tries.get(host) ?? 0) >= LoginGuide.MAX_TRIES) {
      return 'login_tries_used_up';
    }
    const row = await this.logins.findByUserIdAndLoginHost(run.userId, host);
    const { passwordRef } = request;
    if (passwordRef === null) {
      const way = await this.chooseWay(attempt);
      return way === 'password' ? 'password_field_not_found' : way;
    } else if (row?.status === 'kept') {
      await this.pause(run);
      return this.afterSubmit(attempt, row, await this.submit(attempt, passwordRef));
    }

    if (request.methods.length > 0) {
      const way = await this.chooseWay(attempt);
      if (way !== 'password') {
        return way;
      }
    }
    return this.collect(attempt, row, passwordRef);
  }

  private async chooseWay(attempt: Attempt): Promise<'password' | LoginStatus> {
    const { run, request } = attempt;
    const answer = await this.questions.ask(run, {
      kind: 'login_method',
      text: run.texts.say('question.login_method', { site: attempt.site }),
      options: [
        ...(request.passwordRef === null
          ? []
          : [{ id: 'password', label: run.texts.say('option.password'), recommended: true }]),
        ...request.methods.map((method, index) => ({ id: `method_${index + 1}`, label: method })),
        { id: 'forgot', label: run.texts.say('option.forgot') },
        { id: 'cancel', label: run.texts.say('option.cancel') },
      ],
    });
    switch (answer.optionId) {
      case 'password':
        return 'password';
      case 'forgot':
        return 'user_forgot_login';
      default:
        break;
    }

    const method = request.methods[Number(/^method_(\d+)$/.exec(answer.optionId)?.[1]) - 1];
    if (method === undefined) {
      return 'user_cancelled';
    }
    return this.liveViewLogin(attempt, method);
  }

  private async collect(attempt: Attempt, previous: SavedLogin | null, passwordRef: string): Promise<LoginStatus> {
    const { run, host } = attempt;
    const reopening = previous !== null && previous.itemId !== null && previous.status !== 'collecting';

    let row: SavedLogin;
    let item: VaultItemState;
    try {
      if (reopening) {
        row = previous;
        await this.logins.assignRun(row.id, run.runId);
        item = await this.vault.reopenForm(run.userId, host);
      } else {
        row = await this.logins.insertCollecting({
          userId: run.userId,
          loginHost: host,
          itemKey: `login.${host}`,
          runId: run.runId,
        });
        try {
          item = await this.vault.openItem(run.userId, host, attempt.site);
        } catch (error) {
          await this.restore(row, previous);
          throw error;
        }
        await this.logins.attachItem(row.id, item.itemId);
      }
    } catch (error) {
      if (error instanceof VaultUnavailableError && error.code === 'vault_limit') {
        await this.events.notice(run, run.texts.say('notice.vault_full'));
        return this.liveViewLogin(attempt, attempt.site);
      }
      throw error;
    }

    await this.pause(run);
    const answer = await this.askFillLogin(attempt, item, reopening);
    if (answer !== 'submitted') {
      if (reopening && (previous.status === 'kept' || previous.status === 'needs_update')) {
        await this.restore(row, previous);
      } else {
        await this.discard(row);
      }
      return answer === 'another_way' ? this.liveViewLogin(attempt, attempt.site) : 'user_cancelled';
    }

    await this.logins.updateStatusById(row.id, 'trial');
    return this.afterSubmit(attempt, { ...row, status: 'trial' }, await this.submit(attempt, passwordRef));
  }

  private async askFillLogin(attempt: Attempt, item: VaultItemState, reopening: boolean): Promise<string> {
    const { run, host } = attempt;
    const stop = new AbortController();
    const waiting = new Promise<never>(() => undefined);
    const answeredBy = this.vault
      .waitUntilReady(run.userId, host, reopening ? item.version : null, AbortSignal.any([run.signal, stop.signal]))
      .then(
        (state) => (state.ready ? 'submitted' : waiting),
        (error: unknown) => {
          if (!stop.signal.aborted && !run.signal.aborted) {
            this.logger.warn(`waiting for the login of ${host} in run ${run.runId} failed: ${ErrorText.of(error)}`);
          }
          return waiting;
        },
      );
    try {
      const answer = await this.questions.ask(run, {
        kind: 'fill_login',
        text: run.texts.say('question.fill_login', { site: attempt.site }),
        options: [
          { id: 'submitted', label: run.texts.say('option.submitted'), recommended: true },
          { id: 'another_way', label: run.texts.say('option.another_way') },
          { id: 'cancel', label: run.texts.say('option.cancel') },
        ],
        link: async () => {
          if (item.form && Date.parse(item.form.expiresAt) > this.clock().getTime()) {
            return item.form;
          }
          const reopened = await this.vault.reopenForm(run.userId, host);
          if (!reopened.form) {
            throw new VaultUnavailableError('kernel_unavailable', {
              cause: new Error(`the reopened login item of ${host} has no form`),
            });
          }
          return reopened.form;
        },
        answeredBy,
      });
      return answer.optionId;
    } finally {
      stop.abort();
    }
  }

  private async submit(attempt: Attempt, passwordRef: string): Promise<LoginFormResult> {
    const { run, request, host } = attempt;
    const state = this.stateOf(run.runId);
    state.tries.set(host, (state.tries.get(host) ?? 0) + 1);
    return this.form.fillAndSubmit(run, {
      loginHost: host,
      usernameRef: request.usernameRef,
      passwordRef,
      submitRef: request.submitRef,
    });
  }

  private async afterSubmit(attempt: Attempt, row: SavedLogin, result: LoginFormResult): Promise<LoginStatus> {
    if (result === 'form_still_shown') {
      if (row.status === 'kept') {
        await this.logins.updateStatusById(row.id, 'needs_update');
      }
      if ((this.stateOf(attempt.run.runId).tries.get(attempt.host) ?? 0) >= LoginGuide.MAX_TRIES) {
        await this.discard(row);
        return 'login_tries_used_up';
      }
      return 'still_on_login_page';
    }
    if ((result === 'password_field_not_found' || result === 'wrong_host') && row.status !== 'kept') {
      await this.discard(row);
    }
    const statuses: Record<Exclude<LoginFormResult, 'form_still_shown'>, LoginStatus> = {
      form_gone: 'submitted',
      secret_echoed: 'unknown',
      unknown: 'unknown',
      password_field_not_found: 'password_field_not_found',
      wrong_host: 'login_host_not_approved',
    };
    return statuses[result];
  }

  private async askToKeep(run: RunContext, row: SavedLogin): Promise<void> {
    await this.events.notice(run, run.texts.say('notice.login_remembered'));
    const site = await this.siteName(run, row.loginHost);
    const answer = await this.questions.ask(run, {
      kind: 'save_login',
      text: run.texts.say('question.save_login', { site }),
      options: [
        { id: 'keep', label: run.texts.say('option.keep') },
        { id: 'discard', label: run.texts.say('option.discard') },
      ],
    });
    if (answer.optionId === 'keep') {
      await this.logins.updateStatusById(row.id, 'kept');
    } else {
      await this.discard(row);
    }
  }

  private async liveViewLogin(attempt: Attempt, method: string): Promise<LoginStatus> {
    const done = await this.askLiveView(attempt.run, attempt.run.texts.say('question.live_view_login', { method }));
    return done ? 'done_in_live_view' : 'user_cancelled';
  }

  private async askLiveView(run: RunContext, text: string): Promise<boolean> {
    await this.pause(run);
    try {
      const answer = await this.questions.ask(run, {
        kind: 'use_live_view',
        text,
        options: [
          { id: 'done', label: run.texts.say('option.done') },
          { id: 'cancel', label: run.texts.say('option.cancel') },
        ],
        link: () => this.pages.liveViewLink(run),
      });
      return answer.optionId === 'done';
    } finally {
      await this.resume(run);
    }
  }

  private async discard(row: SavedLogin): Promise<void> {
    await this.logins.updateStatusById(row.id, 'deleting');
    await this.removeRow(row);
  }

  private async restore(row: SavedLogin, previous: SavedLogin | null): Promise<void> {
    if (previous === null) {
      await this.logins.deleteById(row.id);
    } else {
      await this.logins.updateStatusById(row.id, previous.status);
    }
  }

  private async removeRow(row: SavedLogin, signal?: AbortSignal): Promise<void> {
    await this.vault.deleteItem(row.userId, row.loginHost, signal);
    await this.logins.deleteById(row.id);
  }

  private async removeAll(rows: SavedLogin[], signal?: AbortSignal): Promise<unknown[]> {
    const failures: unknown[] = [];
    for (const row of rows) {
      if (signal?.aborted) {
        break;
      }
      try {
        await this.removeRow(row, signal);
      } catch (error) {
        failures.push(error);
        this.logger.warn(`saved login ${row.id} could not be removed: ${ErrorText.of(error)}`);
      }
    }
    return failures;
  }

  private async removeLeftoversOfOtherRuns(run: RunContext): Promise<void> {
    const rows = await this.logins.findAllByUserIdAndStatuses(run.userId, LoginGuide.LEFTOVERS);
    await this.removeAll(rows.filter((row) => row.runId !== run.runId));
  }

  private async siteName(run: RunContext, host: string): Promise<string> {
    const state = this.stateOf(run.runId);
    const known = state.names.get(host);
    if (known !== undefined) {
      return known;
    }
    const name = (await this.directory.findNameByHost(run.userId, host)) ?? host;
    state.names.set(host, name);
    return name;
  }

  private stateOf(runId: string): RunState {
    let state = this.runs.get(runId);
    if (state === undefined) {
      state = { tries: new Map(), names: new Map(), paused: false };
      this.runs.set(runId, state);
    }
    return state;
  }

  private async pause(run: RunContext): Promise<void> {
    const state = this.stateOf(run.runId);
    if (!state.paused) {
      await this.pages.pauseReplay(run.runId);
      state.paused = true;
    }
  }

  private async resume(run: RunContext): Promise<void> {
    const state = this.runs.get(run.runId);
    if (!state?.paused) {
      return;
    }
    state.paused = false;
    try {
      await this.pages.resumeReplay(run.runId);
    } catch (error) {
      this.logger.warn(`replay of run ${run.runId} could not be resumed: ${ErrorText.of(error)}`);
    }
  }

  private asRunError(error: unknown): unknown {
    return error instanceof VaultUnavailableError ? new RunFailedError('kernel_unavailable', { cause: error }) : error;
  }
}
