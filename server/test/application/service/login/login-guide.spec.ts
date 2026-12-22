import { Logger } from '@nestjs/common';
import { sql, type Kysely } from 'kysely';
import type { Database } from '@/adapter/outbound/kysely/schema.js';
import { AgentTextAdapter } from '@/adapter/outbound/repository/agent-text.adapter.js';
import { ConfirmedSiteAdapter } from '@/adapter/outbound/repository/confirmed-site.adapter.js';
import { ConversationAdapter } from '@/adapter/outbound/repository/conversation.adapter.js';
import { SavedLoginAdapter } from '@/adapter/outbound/repository/saved-login.adapter.js';
import { UserAdapter } from '@/adapter/outbound/repository/user.adapter.js';
import { WellKnownSiteAdapter } from '@/adapter/outbound/repository/well-known-site.adapter.js';
import type { BrowserPages, TemporaryLink } from '@/application/port/outbound/browser-page.port.js';
import type { LoginForm, LoginFormResult, LoginFormTarget } from '@/application/port/outbound/login-form.port.js';
import {
  VaultUnavailableError,
  type LoginVault,
  type VaultItemState,
} from '@/application/port/outbound/login-vault.port.js';
import type { SavedLoginStatus } from '@/application/port/outbound/saved-login.port.js';
import { AgentTextBook } from '@/application/service/agent/agent-text-book.js';
import {
  QuestionExpiredError,
  type LoginRequest,
  type NewQuestion,
  type RunEvents,
  type UserAnswer,
  type UserQuestions,
} from '@/application/service/agent/collaborators.js';
import { LoginGuide } from '@/application/service/login/login-guide.js';
import { SavedSiteDirectory } from '@/application/service/site/site-directory.js';
import { SiteTable } from '@/application/service/site/site-table.js';
import { RunCancelledError } from '@/application/service/run/run-cancelled-error.js';
import { RunFailedError } from '@/application/service/run/run-failed-error.js';
import type { RunContext } from '@/application/service/run/run-context.js';
import { startTestDatabase } from '../../../__support__/test-database.js';

type Scripted = string | Error | ((question: NewQuestion) => Promise<UserAnswer>);

describe('LoginGuide', () => {
  let db: Kysely<Database>;
  let stop: () => Promise<void>;
  let texts: RunContext['texts'];
  let logins: SavedLoginAdapter;

  let calls: string[];
  let now: Date;

  class FakeVault implements LoginVault {
    public items = new Map<string, { ready: boolean; version: number }>();
    public openFailure: VaultUnavailableError | null = null;
    public openWaits = 0;
    public rowStatusAtOpen: string | null = null;
    public rowStatusAtDelete: (string | null)[] = [];
    public waitAfter: (number | null)[] = [];
    public waitFailure: Error | null = null;
    public reopened = 0;
    private waiters: { after: number | null; signal: AbortSignal; settle: () => void; key: string }[] = [];
    public userId = '';

    public async openItem(userId: string, host: string): Promise<VaultItemState> {
      this.rowStatusAtOpen = (await logins.findByUserIdAndLoginHost(userId, host))?.status ?? null;
      if (this.openFailure) {
        throw this.openFailure;
      }
      this.calls(`open:${host}`);
      const item = this.items.get(host) ?? { ready: false, version: 1 };
      this.items.set(host, item);
      return this.state(host);
    }

    public async reopenForm(_userId: string, host: string): Promise<VaultItemState> {
      this.reopened += 1;
      this.calls(`reopen:${host}`);
      const item = this.items.get(host) ?? { ready: false, version: 1 };
      this.items.set(host, { ready: false, version: item.version });
      return this.state(host);
    }

    public waitUntilReady(
      _userId: string,
      host: string,
      afterVersion: number | null,
      signal: AbortSignal,
    ): Promise<VaultItemState> {
      this.waitAfter.push(afterVersion);
      if (this.waitFailure) {
        return Promise.reject(this.waitFailure);
      }
      this.openWaits += 1;
      return new Promise<VaultItemState>((resolve) => {
        const settle = (): void => {
          const index = this.waiters.findIndex((waiter) => waiter.settle === settle);
          if (index < 0) {
            return;
          }
          this.waiters.splice(index, 1);
          this.openWaits -= 1;
          resolve(this.state(host));
        };
        this.waiters.push({ after: afterVersion, signal, settle, key: host });
        signal.addEventListener('abort', settle, { once: true });
        if (signal.aborted) {
          settle();
        }
      });
    }

    public fill(): Promise<'completed'> {
      return Promise.resolve('completed');
    }

    public async deleteItem(userId: string, host: string): Promise<void> {
      this.rowStatusAtDelete.push((await logins.findByUserIdAndLoginHost(userId, host))?.status ?? null);
      this.calls(`delete-item:${host}`);
      this.items.delete(host);
    }

    public listItemHosts(userId: string): Promise<string[]> {
      return Promise.resolve(userId === this.userId ? [...this.items.keys()] : []);
    }

    public deleteVault(): Promise<void> {
      return Promise.resolve();
    }

    public submitPassword(host: string): void {
      const item = this.items.get(host) ?? { ready: false, version: 1 };
      item.ready = true;
      item.version += 1;
      this.items.set(host, item);
      for (const waiter of this.waiters.slice()) {
        if (waiter.key === host && (waiter.after === null || waiter.after < item.version)) {
          waiter.settle();
        }
      }
    }

    private calls(entry: string): void {
      calls.push(entry);
    }

    private state(host: string): VaultItemState {
      const item = this.items.get(host)!;
      return {
        itemId: `item-${host}`,
        ready: item.ready,
        version: item.version,
        form: {
          url: `https://form.test/${host}/secret-form-link`,
          expiresAt: new Date(now.getTime() + 600_000).toISOString(),
        },
      };
    }
  }

  let asked: NewQuestion[];
  let answers: Record<string, Scripted[]>;
  let formResults: LoginFormResult[];
  let fills: LoginFormTarget[];
  let notices: string[];
  let pageUrl: string;
  let directory: SavedSiteDirectory;
  let confirmedSites: ConfirmedSiteAdapter;
  let guide: LoginGuide;
  let vault: FakeVault;

  beforeAll(async () => {
    ({ db, stop } = await startTestDatabase());
    texts = await new AgentTextBook(new AgentTextAdapter(db)).load();
    logins = new SavedLoginAdapter(db);
    confirmedSites = new ConfirmedSiteAdapter(db);
  }, 90_000);

  afterAll(async () => {
    await stop();
  });

  beforeEach(async () => {
    await sql`DELETE FROM saved_logins`.execute(db);
    calls = [];
    asked = [];
    answers = {};
    formResults = [];
    fills = [];
    notices = [];
    pageUrl = 'https://nid.naver.com/nidlogin.login';
    now = new Date('2026-12-21T09:00:00.000Z');
    vault = new FakeVault();

    const questions: UserQuestions = {
      async ask(_run, question) {
        calls.push(`ask:${question.kind}`);
        asked.push(question);
        const next = answers[question.kind]?.shift();
        if (next === undefined) {
          throw new Error(`unscripted question ${question.kind}`);
        } else if (next instanceof Error) {
          throw next;
        } else if (typeof next === 'function') {
          return next(question);
        } else {
          return { optionId: next };
        }
      },
    };
    const form: LoginForm = {
      fillAndSubmit(_run, target) {
        calls.push('fill');
        fills.push(target);
        const result = formResults.shift();
        if (result === undefined) {
          throw new Error('unscripted fill');
        }
        return Promise.resolve(result);
      },
    };
    const pages = {
      forRun: () => ({ currentUrl: () => Promise.resolve(pageUrl) }),
      liveViewLink: (): Promise<TemporaryLink> =>
        Promise.resolve({ url: 'https://live.test/secret-live-link', expiresAt: '2026-12-21T09:10:00.000Z' }),
      pauseReplay: (): Promise<void> => {
        calls.push('pause');
        return Promise.resolve();
      },
      resumeReplay: (): Promise<void> => {
        calls.push('resume');
        return Promise.resolve();
      },
    } as unknown as BrowserPages;
    const events = {
      notice: (_run: RunContext, text: string): Promise<void> => {
        notices.push(text);
        return Promise.resolve();
      },
    } as unknown as RunEvents;
    directory = new SavedSiteDirectory(confirmedSites, new WellKnownSiteAdapter(db), new SiteTable());
    guide = new LoginGuide(logins, new UserAdapter(db), vault, form, pages, questions, events, directory, () => now);
  });

  async function seedRun(): Promise<RunContext> {
    const user = await db
      .insertInto('users')
      .values({ display_name: 'u', access_key_hash: crypto.randomUUID(), revoked_at: null })
      .returning('id')
      .executeTakeFirstOrThrow();
    const conversationId = await new ConversationAdapter(db).insertByUserId(user.id);
    vault.userId = user.id;
    const row = await db
      .insertInto('runs')
      .values({
        conversation_id: conversationId,
        user_id: user.id,
        client_message_id: crypto.randomUUID(),
        user_text: '네이버에 로그인해 줘',
        answer: null,
        status: 'running',
        result: null,
        failure_code: null,
        site_host: null,
        kernel_task_id: null,
        reported_at: null,
        ended_at: null,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    return {
      runId: row.id,
      conversationId,
      userId: user.id,
      permissionLevel: 'ask_before_changes',
      userText: '네이버에 로그인해 줘',
      today: '2026-12-21',
      history: [],
      signal: new AbortController().signal,
      texts,
    };
  }

  async function seedRow(
    run: RunContext,
    host: string,
    status: SavedLoginStatus,
    runId: string | null = run.runId,
  ): Promise<string> {
    vault.items.set(host, { ready: true, version: 2 });
    const row = await db
      .insertInto('saved_logins')
      .values({
        user_id: run.userId,
        login_host: host,
        item_key: `login.${host}`,
        item_id: `item-${host}`,
        run_id: runId,
        status,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    return row.id;
  }

  async function statusOf(run: RunContext, host = 'nid.naver.com'): Promise<string | null> {
    return (await logins.findByUserIdAndLoginHost(run.userId, host))?.status ?? null;
  }

  const passwordLogin: LoginRequest = { usernameRef: 'e1', passwordRef: 'e2', submitRef: 'e3', methods: [] };

  function submittedBy(...results: LoginFormResult[]): void {
    answers.fill_login = results.map(() => async () => {
      vault.submitPassword('nid.naver.com');
      return { optionId: 'submitted' };
    });
    formResults.push(...results);
  }

  function questionAt(index: number): NewQuestion {
    const question = asked[index];
    expect(question).toBeDefined();
    return question!;
  }

  function optionIds(kind: string): string[] {
    return asked.find((question) => question.kind === kind)!.options.map((option) => option.id);
  }

  describe('a first login', () => {
    it('[when]:the user types the password and the page is signed in, [then]:the row is a trial until the model confirms', async () => {
      submittedBy('form_gone');
      const run = await seedRun();

      const status = await guide.logIn(run, passwordLogin);

      expect(status).toBe('submitted');
      expect(await statusOf(run)).toBe('trial');
      expect(asked.map((question) => question.kind)).toEqual(['fill_login']);
      expect(fills).toEqual([{ loginHost: 'nid.naver.com', usernameRef: 'e1', passwordRef: 'e2', submitRef: 'e3' }]);
    });

    it('[when]:the vault item is opened, [then]:the row already exists as collecting', async () => {
      submittedBy('form_gone');
      const run = await seedRun();

      await guide.logIn(run, passwordLogin);

      expect(vault.rowStatusAtOpen).toBe('collecting');
    });

    it('[when]:the user says keep, [then]:the row becomes kept and the vault item stays', async () => {
      submittedBy('form_gone');
      answers.save_login = ['keep'];
      const run = await seedRun();
      await guide.logIn(run, passwordLogin);

      await guide.confirmLogin(run, true);

      expect(await statusOf(run)).toBe('kept');
      expect(vault.items.has('nid.naver.com')).toBe(true);
      expect(notices).toEqual(['로그인 상태를 기억해 둘게요. 언제든 지울 수 있어요.']);
      expect(asked.at(-1)?.text).toContain('네이버');
      expect(asked.at(-1)?.options.map((option) => option.id)).toEqual(['keep', 'discard']);
    });

    it('[when]:the user says discard, [then]:the vault item goes before the row and both are gone', async () => {
      submittedBy('form_gone');
      answers.save_login = ['discard'];
      const run = await seedRun();
      await guide.logIn(run, passwordLogin);

      await guide.confirmLogin(run, true);

      expect(await statusOf(run)).toBeNull();
      expect(vault.items.has('nid.naver.com')).toBe(false);
      expect(vault.rowStatusAtDelete.at(-1)).toBe('deleting');
    });

    it('[when]:the page is not signed in, [then]:nothing is kept and no save question is asked', async () => {
      submittedBy('form_gone');
      const run = await seedRun();
      await guide.logIn(run, passwordLogin);

      await guide.confirmLogin(run, false);

      expect(await statusOf(run)).toBeNull();
      expect(vault.items.has('nid.naver.com')).toBe(false);
      expect(asked.map((question) => question.kind)).toEqual(['fill_login']);
    });

    it('[when]:the save question gets no answer before the run ends, [then]:confirming fails and the row stays a trial', async () => {
      submittedBy('form_gone');
      answers.save_login = [new RunCancelledError()];
      const run = await seedRun();
      await guide.logIn(run, passwordLogin);

      await expect(guide.confirmLogin(run, true)).rejects.toBeInstanceOf(RunCancelledError);

      expect(await statusOf(run)).toBe('trial');
    });

    it('[when]:the run ends after an unanswered save question, [then]:the end of the run removes the login', async () => {
      submittedBy('form_gone');
      answers.save_login = [new RunCancelledError()];
      const run = await seedRun();

      await guide.logIn(run, passwordLogin);
      await guide.confirmLogin(run, true).catch(() => undefined);

      await guide.endRun(run.runId);

      expect(await statusOf(run)).toBeNull();
      expect(vault.items.has('nid.naver.com')).toBe(false);
    });

    it('[when]:there is no trial row, [then]:confirming a login asks nothing', async () => {
      const run = await seedRun();

      await guide.confirmLogin(run, true);

      expect(asked).toEqual([]);
      expect(notices).toEqual([]);
    });
  });

  describe('the card and the vault wait', () => {
    it('[when]:the vault item turns ready before the button, [then]:it answers as submitted and no wait stays open', async () => {
      formResults.push('form_gone');
      answers.fill_login = [
        async (question) => {
          vault.submitPassword('nid.naver.com');
          return { optionId: await question.answeredBy! };
        },
      ];
      const run = await seedRun();

      const status = await guide.logIn(run, passwordLogin);

      expect(status).toBe('submitted');
      expect(vault.openWaits).toBe(0);
    });

    it('[when]:the vault wait fails, [then]:the failure is logged and the card still waits for the button', async () => {
      const warn = vi.spyOn(Logger.prototype, 'warn');
      vault.waitFailure = new Error('vault wait broke');
      formResults.push('form_gone');
      answers.fill_login = [async () => ({ optionId: 'submitted' })];
      const run = await seedRun();

      await guide.logIn(run, passwordLogin);

      expect(warn.mock.calls.map((call) => String(call[0])).join('\n')).toContain('vault wait broke');
    });

    it('[when]:the button is pressed first, [then]:the vault wait is closed', async () => {
      formResults.push('form_gone');
      answers.fill_login = [async () => ({ optionId: 'submitted' })];
      const run = await seedRun();

      await guide.logIn(run, passwordLogin);

      expect(vault.openWaits).toBe(0);
    });

    it('[when]:the question ends with an error, [then]:the vault wait is closed too', async () => {
      answers.fill_login = [new QuestionExpiredError()];
      const run = await seedRun();

      await expect(guide.logIn(run, passwordLogin)).rejects.toBeInstanceOf(QuestionExpiredError);

      expect(vault.openWaits).toBe(0);
    });

    it('[when]:the link is requested, [then]:the Kernel form link is handed out on request only', async () => {
      submittedBy('form_gone');
      const run = await seedRun();
      await guide.logIn(run, passwordLogin);

      const card = questionAt(0);

      expect(card.link).toBeDefined();
      expect((await card.link!()).url).toBe('https://form.test/nid.naver.com/secret-form-link');
      expect(JSON.stringify({ text: card.text, options: card.options, notices })).not.toContain('secret-form-link');
    });

    it('[when]:the card is built, [then]:it offers submitted, another_way and cancel and names the site', async () => {
      submittedBy('form_gone');
      const run = await seedRun();

      await guide.logIn(run, passwordLogin);

      expect(optionIds('fill_login')).toEqual(['submitted', 'another_way', 'cancel']);
      expect(questionAt(0).text).toContain('네이버');
    });

    it('[when]:the user picks another way, [then]:a live view question names the site, the item and row are removed', async () => {
      answers.fill_login = ['another_way'];
      answers.use_live_view = ['done'];
      const run = await seedRun();

      const status = await guide.logIn(run, passwordLogin);

      expect(status).toBe('done_in_live_view');
      expect(questionAt(1).kind).toBe('use_live_view');
      expect(questionAt(1).text).toContain('네이버');
      expect(questionAt(1).options.map((option) => option.id)).toEqual(['done', 'cancel']);
      expect((await questionAt(1).link!()).url).toBe('https://live.test/secret-live-link');
      expect(await statusOf(run)).toBeNull();
      expect(vault.items.has('nid.naver.com')).toBe(false);
    });

    it('[when]:the user cancels the card, [then]:the status is user_cancelled and the vault item is removed', async () => {
      answers.fill_login = ['cancel'];
      const run = await seedRun();

      const status = await guide.logIn(run, passwordLogin);

      expect(status).toBe('user_cancelled');
      expect(await statusOf(run)).toBeNull();
      expect(vault.items.has('nid.naver.com')).toBe(false);
    });
  });

  describe('a kept login', () => {
    it('[when]:a kept login exists and the page has a password field, [then]:it is filled without a card', async () => {
      const run = await seedRun();
      await seedRow(run, 'nid.naver.com', 'kept', null);
      formResults.push('form_gone');

      const status = await guide.logIn(run, passwordLogin);

      expect(status).toBe('submitted');
      expect(asked).toEqual([]);
      expect(fills).toHaveLength(1);
      expect(await statusOf(run)).toBe('kept');
    });

    it('[when]:the kept login no longer works, [then]:it needs an update and the form is reopened for a newer version', async () => {
      const run = await seedRun();
      await seedRow(run, 'nid.naver.com', 'kept', null);
      formResults.push('form_still_shown', 'form_gone');
      let statusAtCard: string | null = null;
      answers.fill_login = [
        async () => {
          statusAtCard = await statusOf(run);
          vault.submitPassword('nid.naver.com');
          return { optionId: 'submitted' };
        },
      ];

      const first = await guide.logIn(run, passwordLogin);
      const status = await guide.logIn(run, passwordLogin);

      expect(first).toBe('still_on_login_page');
      expect(asked).toEqual([questionAt(0)]);
      expect(status).toBe('submitted');
      expect(statusAtCard).toBe('needs_update');
      expect(vault.reopened).toBe(1);
      expect(vault.waitAfter).toEqual([2]);
      expect(asked.map((question) => question.kind)).toEqual(['fill_login']);
      expect(await statusOf(run)).toBe('trial');
    });

    it('[when]:the request has no password field, [then]:the kept login is not used and the user chooses a method', async () => {
      const run = await seedRun();
      await seedRow(run, 'nid.naver.com', 'kept', null);
      answers.login_method = ['cancel'];

      const status = await guide.logIn(run, {
        usernameRef: null,
        passwordRef: null,
        submitRef: null,
        methods: ['카카오'],
      });

      expect(status).toBe('user_cancelled');
      expect(fills).toEqual([]);
    });

    it('[when]:asked whether a kept login will be used and there is no kept row, [then]:false', async () => {
      const run = await seedRun();

      const used = await guide.willUseKeptLogin(run, passwordLogin);

      expect(used).toBe(false);
    });

    it('[when]:asked whether a kept login will be used with a kept row and a password field, [then]:true', async () => {
      const run = await seedRun();
      await seedRow(run, 'nid.naver.com', 'kept', null);

      const used = await guide.willUseKeptLogin(run, passwordLogin);

      expect(used).toBe(true);
    });

    it('[when]:asked whether a kept login will be used and there is no password field, [then]:false', async () => {
      const run = await seedRun();
      await seedRow(run, 'nid.naver.com', 'kept', null);

      const used = await guide.willUseKeptLogin(run, { ...passwordLogin, passwordRef: null });

      expect(used).toBe(false);
    });
  });

  describe('wrong passwords', () => {
    it('[when]:two passwords in a row are wrong, [then]:the second round ends with login_tries_used_up', async () => {
      submittedBy('form_still_shown', 'form_still_shown');
      const run = await seedRun();

      const first = await guide.logIn(run, passwordLogin);
      const status = await guide.logIn(run, passwordLogin);

      expect(first).toBe('still_on_login_page');
      expect(status).toBe('login_tries_used_up');
      expect(asked.map((question) => question.kind)).toEqual(['fill_login', 'fill_login']);
      expect(fills).toHaveLength(2);
      expect(await statusOf(run)).toBeNull();
      expect(vault.items.has('nid.naver.com')).toBe(false);
    });

    it('[when]:the tries are used up, [then]:another log in for the host asks nothing and fills nothing', async () => {
      submittedBy('form_still_shown', 'form_still_shown');
      const run = await seedRun();

      await guide.logIn(run, passwordLogin);
      await guide.logIn(run, passwordLogin);
      calls.length = 0;

      const status = await guide.logIn(run, passwordLogin);

      expect(status).toBe('login_tries_used_up');
      expect(calls).toEqual([]);
    });

    it('[when]:the first password is wrong and the second works, [then]:the second fill is submitted', async () => {
      submittedBy('form_still_shown', 'form_gone');
      const run = await seedRun();

      await guide.logIn(run, passwordLogin);
      const status = await guide.logIn(run, passwordLogin);

      expect(status).toBe('submitted');
      expect(vault.waitAfter).toEqual([null, 2]);
    });

    it('[when]:a kept login fails and the user cancels the new card, [then]:the login stays as needs_update with its vault item', async () => {
      const run = await seedRun();
      await seedRow(run, 'nid.naver.com', 'kept', null);
      formResults.push('form_still_shown');
      answers.fill_login = ['cancel'];

      await guide.logIn(run, passwordLogin);
      const status = await guide.logIn(run, passwordLogin);

      expect(status).toBe('user_cancelled');
      expect(await statusOf(run)).toBe('needs_update');
      expect(vault.items.has('nid.naver.com')).toBe(true);
    });

    it('[when]:a kept login fails and the user picks another way at the card, [then]:the login stays as needs_update with its vault item', async () => {
      const run = await seedRun();
      await seedRow(run, 'nid.naver.com', 'kept', null);
      formResults.push('form_still_shown');
      answers.fill_login = ['another_way'];
      answers.use_live_view = ['done'];

      await guide.logIn(run, passwordLogin);
      const status = await guide.logIn(run, passwordLogin);

      expect(status).toBe('done_in_live_view');
      expect(await statusOf(run)).toBe('needs_update');
      expect(vault.items.has('nid.naver.com')).toBe(true);
    });
  });

  describe('results of the form', () => {
    it.each([
      ['unknown', 'unknown'],
      ['secret_echoed', 'unknown'],
      ['password_field_not_found', 'password_field_not_found'],
      ['wrong_host', 'login_host_not_approved'],
    ] as const)('[when]:the form says %s, [then]:the status is %s', async (result, expected) => {
      submittedBy(result);
      const run = await seedRun();

      expect(await guide.logIn(run, passwordLogin)).toBe(expected);
    });

    it('[when]:the field is not found for a typed password, [then]:the trial login is removed at once', async () => {
      submittedBy('password_field_not_found');
      const run = await seedRun();

      await guide.logIn(run, passwordLogin);

      expect(await statusOf(run)).toBeNull();
      expect(vault.items.has('nid.naver.com')).toBe(false);
    });
  });

  describe('other ways to log in', () => {
    const withMethods: LoginRequest = {
      usernameRef: 'e1',
      passwordRef: 'e2',
      submitRef: 'e3',
      methods: ['카카오', '구글'],
    };

    it('[when]:the page shows methods, [then]:the options are password, one per method, forgot and cancel', async () => {
      answers.login_method = ['cancel'];
      const run = await seedRun();

      await guide.logIn(run, withMethods);

      expect(optionIds('login_method')).toEqual(['password', 'method_1', 'method_2', 'forgot', 'cancel']);
      expect(questionAt(0).options.map((option) => option.label)).toEqual([
        '아이디와 비밀번호로 로그인',
        '카카오',
        '구글',
        '기억이 안 나요',
        '그만두기',
      ]);
      expect(questionAt(0).text).toContain('네이버');
    });

    it('[when]:there is no password field, [then]:the password option is left out', async () => {
      answers.login_method = ['cancel'];
      const run = await seedRun();

      await guide.logIn(run, { ...withMethods, passwordRef: null });

      expect(optionIds('login_method')).toEqual(['method_1', 'method_2', 'forgot', 'cancel']);
    });

    it('[when]:the user picks a method and finishes in live view, [then]:the question names the method and the status is done_in_live_view', async () => {
      answers.login_method = ['method_2'];
      answers.use_live_view = ['done'];
      const run = await seedRun();

      const status = await guide.logIn(run, withMethods);

      expect(status).toBe('done_in_live_view');
      expect(questionAt(1).text).toBe('구글 로그인을 직접 해 주세요.');
      expect(await statusOf(run)).toBeNull();
    });

    it('[when]:the user cancels the live view, [then]:the status is user_cancelled', async () => {
      answers.login_method = ['method_1'];
      answers.use_live_view = ['cancel'];
      const run = await seedRun();

      expect(await guide.logIn(run, withMethods)).toBe('user_cancelled');
    });

    it('[when]:the user forgot the login, [then]:the status is user_forgot_login', async () => {
      answers.login_method = ['forgot'];
      const run = await seedRun();

      expect(await guide.logIn(run, withMethods)).toBe('user_forgot_login');
    });

    it('[when]:the user cancels the method question, [then]:the status is user_cancelled', async () => {
      answers.login_method = ['cancel'];
      const run = await seedRun();

      expect(await guide.logIn(run, withMethods)).toBe('user_cancelled');
    });

    it('[when]:the user picks password among methods, [then]:the card follows', async () => {
      answers.login_method = ['password'];
      submittedBy('form_gone');
      const run = await seedRun();

      expect(await guide.logIn(run, withMethods)).toBe('submitted');
    });
  });

  describe('the login host', () => {
    it('[when]:the page is not https, [then]:the status is login_page_not_secure and nothing is asked', async () => {
      pageUrl = 'http://nid.naver.com/login';
      const run = await seedRun();

      expect(await guide.logIn(run, passwordLogin)).toBe('login_page_not_secure');
      expect(calls).toEqual([]);
    });

    it('[when]:the host is not approved and the user refuses, [then]:no login card appears and nothing is stored', async () => {
      pageUrl = 'https://login.shop.example/';
      answers.confirm_site = ['no'];
      const run = await seedRun();

      const status = await guide.logIn(run, passwordLogin);

      expect(status).toBe('login_host_not_approved');
      expect(asked.map((question) => question.kind)).toEqual(['confirm_site']);
      expect(questionAt(0).text).toBe(
        'login.shop.example의 로그인 페이지가 login.shop.example에서 열렸어요. 이곳에 로그인해도 될까요?',
      );
      expect(await directory.isApproved(run.userId, 'login.shop.example')).toBe(false);
      expect(vault.items.size).toBe(0);
    });

    it('[when]:the host is not approved and the user confirms, [then]:the host is remembered and the card follows', async () => {
      pageUrl = 'https://login.shop.example/signin?next=/me';
      answers.confirm_site = ['yes'];
      submittedBy('form_gone');
      vault.items.clear();
      const run = await seedRun();

      const status = await guide.logIn(run, passwordLogin);

      expect(status).toBe('submitted');
      expect(asked.map((question) => question.kind)).toEqual(['confirm_site', 'fill_login']);
      expect(await confirmedSites.findByUserIdAndHost(run.userId, 'login.shop.example')).toMatchObject({
        name: 'login.shop.example',
        url: 'https://login.shop.example/',
      });
    });

    it('[when]:the name is known to the directory, [then]:the sentences use it', async () => {
      answers.login_method = ['cancel'];
      const run = await seedRun();

      await guide.logIn(run, { ...passwordLogin, methods: ['카카오'] });

      expect(questionAt(0).text).toBe('네이버에 어떤 방법으로 로그인할까요?');
    });

    it('[when]:the name is not known to the directory, [then]:the sentences use the host', async () => {
      const run = await seedRun();
      await directory.remember(run.userId, { name: 'shop', url: 'https://unknown.example/' });
      vi.spyOn(directory, 'findNameByHost').mockResolvedValue(null);
      pageUrl = 'https://unknown.example/login';
      answers.login_method = ['cancel'];

      await guide.logIn(run, { ...passwordLogin, methods: ['카카오'] });

      expect(questionAt(0).text).toBe('unknown.example에 어떤 방법으로 로그인할까요?');
    });
  });

  describe('a full vault', () => {
    it('[when]:the vault is full, [then]:live view is offered and the run does not fail', async () => {
      vault.openFailure = new VaultUnavailableError('vault_limit');
      answers.use_live_view = ['done'];
      const run = await seedRun();

      const status = await guide.logIn(run, passwordLogin);

      expect(status).toBe('done_in_live_view');
      expect(asked.map((question) => question.kind)).toEqual(['use_live_view']);
      expect(notices).toEqual(['로그인 정보를 저장할 자리가 가득 찼어요. 이번에는 화면에서 직접 로그인해 주세요.']);
      expect(await statusOf(run)).toBeNull();
    });

    it('[when]:the vault is full and the user cancels the live view, [then]:the status is user_cancelled', async () => {
      vault.openFailure = new VaultUnavailableError('vault_limit');
      answers.use_live_view = ['cancel'];
      const run = await seedRun();

      expect(await guide.logIn(run, passwordLogin)).toBe('user_cancelled');
    });

    it('[when]:Kernel is unavailable, [then]:the run fails with kernel_unavailable and the row is gone', async () => {
      vault.openFailure = new VaultUnavailableError('kernel_unavailable');
      const run = await seedRun();

      await expect(guide.logIn(run, passwordLogin)).rejects.toMatchObject(new RunFailedError('kernel_unavailable'));
      expect(await statusOf(run)).toBeNull();
    });
  });

  describe('the replay', () => {
    it('[when]:a login is typed and confirmed, [then]:the replay is paused before the card and resumes only after the confirmation', async () => {
      submittedBy('form_gone');
      answers.save_login = ['keep'];
      const run = await seedRun();

      await guide.logIn(run, passwordLogin);
      await guide.confirmLogin(run, true);

      expect(calls.indexOf('pause')).toBeLessThan(calls.indexOf('ask:fill_login'));
      const between = calls.slice(calls.indexOf('pause'), calls.lastIndexOf('resume'));
      expect(between).not.toContain('resume');
      expect(calls.at(-1)).toBe('resume');
    });

    it('[when]:the user ends the login without a submit, [then]:the replay is back before the status returns', async () => {
      answers.fill_login = ['cancel'];
      const run = await seedRun();

      await guide.logIn(run, passwordLogin);

      expect(calls.at(-1)).toBe('resume');
      expect(calls.indexOf('pause')).toBeLessThan(calls.indexOf('ask:fill_login'));
    });

    it('[when]:a kept login is filled, [then]:the replay is paused before the fill', async () => {
      const run = await seedRun();
      await seedRow(run, 'nid.naver.com', 'kept', null);
      formResults.push('form_gone');

      await guide.logIn(run, passwordLogin);
      await guide.confirmLogin(run, true);

      expect(calls.indexOf('pause')).toBeLessThan(calls.indexOf('fill'));
      expect(calls.at(-1)).toBe('resume');
    });

    it('[when]:the live view of a method ends, [then]:the replay was paused before the card and resumes after', async () => {
      answers.login_method = ['method_1'];
      answers.use_live_view = ['done'];
      const run = await seedRun();

      await guide.logIn(run, { ...passwordLogin, methods: ['카카오'] });

      expect(calls.indexOf('pause')).toBeLessThan(calls.indexOf('ask:use_live_view'));
      expect(calls.at(-1)).toBe('resume');
    });

    it('[when]:the question fails during a hand-over, [then]:the replay still resumes', async () => {
      answers.use_live_view = [new QuestionExpiredError()];
      const run = await seedRun();

      await expect(guide.handOver(run, '캡차를 풀어 주세요')).rejects.toBeInstanceOf(QuestionExpiredError);

      expect(calls).toEqual(['pause', 'ask:use_live_view', 'resume']);
    });
  });

  describe('hand over', () => {
    it('[when]:the user finishes, [then]:the answer is done and the question carries the request and a live view link', async () => {
      answers.use_live_view = ['done'];
      const run = await seedRun();

      const result = await guide.handOver(run, '캡차를 풀어 주세요');

      expect(result).toBe('done');
      expect(questionAt(0).text).toBe(
        '직접 해 주셔야 하는 일이 있어요. 캡차를 풀어 주세요 화면을 열어서 해 주시고, 끝나면 "끝났어요"를 눌러 주세요.',
      );
      expect(questionAt(0).options.map((option) => option.id)).toEqual(['done', 'cancel']);
      expect((await questionAt(0).link!()).url).toBe('https://live.test/secret-live-link');
    });

    it('[when]:the user cancels, [then]:the answer is cancelled', async () => {
      answers.use_live_view = ['cancel'];
      const run = await seedRun();

      expect(await guide.handOver(run, '직접 해 주세요')).toBe('cancelled');
    });
  });

  describe('the end of a run and the start of the server', () => {
    it('[when]:a run ends, [then]:its collecting, trial and deleting rows go, the item first, and kept rows stay', async () => {
      const run = await seedRun();
      await seedRow(run, 'a.example', 'collecting');
      await seedRow(run, 'b.example', 'trial');
      await seedRow(run, 'c.example', 'deleting');
      await seedRow(run, 'd.example', 'kept');
      await seedRow(run, 'e.example', 'needs_update');
      const other = await seedRun();
      await seedRow(other, 'f.example', 'trial');

      await guide.endRun(run.runId);

      expect((await logins.findAllByUserId(run.userId)).map((row) => row.loginHost).sort()).toEqual([
        'd.example',
        'e.example',
      ]);
      expect((await logins.findAllByUserId(other.userId)).map((row) => row.loginHost)).toEqual(['f.example']);
      expect(vault.rowStatusAtDelete).toEqual(['collecting', 'trial', 'deleting']);
      expect(vault.items.has('a.example')).toBe(false);
    });

    it('[when]:the server stopped between the fill and the answer, [then]:the next start removes the row and the item', async () => {
      submittedBy('form_gone');
      answers.fill_login = [() => new Promise(() => undefined)];
      const run = await seedRun();

      void guide.logIn(run, passwordLogin);
      await vi.waitFor(async () => expect(await statusOf(run)).toBe('collecting'));
      await vi.waitFor(() => expect(asked).toHaveLength(1));

      await guide.sweepAtBoot();

      expect(await statusOf(run)).toBeNull();
      expect(vault.items.has('nid.naver.com')).toBe(false);
    });

    it('[when]:the server starts, [then]:vault items without a row are removed and items with a row stay', async () => {
      const run = await seedRun();
      await seedRow(run, 'kept.example', 'kept');
      vault.items.set('orphan.example', { ready: true, version: 2 });

      await guide.sweepAtBoot();

      expect([...vault.items.keys()]).toEqual(['kept.example']);
    });

    it('[when]:the sweep is stopped before it starts, [then]:no vault item is removed', async () => {
      const run = await seedRun();
      await seedRow(run, 'kept.example', 'kept');
      vault.items.set('orphan.example', { ready: true, version: 2 });

      await guide.sweepAtBoot(AbortSignal.abort());

      expect(vault.items.has('orphan.example')).toBe(true);
    });

    it('[when]:the item is already gone at Kernel, [then]:the row still goes', async () => {
      const run = await seedRun();
      await seedRow(run, 'a.example', 'trial');
      vault.items.delete('a.example');

      await guide.endRun(run.runId);

      expect(await logins.findAllByUserId(run.userId)).toEqual([]);
    });

    it('[when]:the end of the run is past its deadline, [then]:endRun fails and the rows stay', async () => {
      const run = await seedRun();
      await seedRow(run, 'a.example', 'trial');

      await expect(guide.endRun(run.runId, AbortSignal.abort())).rejects.toThrow();

      expect((await logins.findAllByUserId(run.userId)).map((row) => row.loginHost)).toEqual(['a.example']);
    });

    it('[when]:deleting an item fails, [then]:its row stays for the next try and the others are still removed', async () => {
      const run = await seedRun();
      await seedRow(run, 'a.example', 'trial');
      await seedRow(run, 'b.example', 'trial');
      const original = vault.deleteItem.bind(vault);
      vault.deleteItem = async (userId, host) => {
        if (host === 'a.example') {
          throw new VaultUnavailableError('kernel_unavailable');
        }
        await original(userId, host);
      };

      await expect(guide.endRun(run.runId)).rejects.toBeInstanceOf(VaultUnavailableError);

      expect((await logins.findAllByUserId(run.userId)).map((row) => row.loginHost)).toEqual(['a.example']);
    });

    it('[when]:a new login starts, [then]:the leftovers of the same user from another run are removed first', async () => {
      const run = await seedRun();
      await seedRow(run, 'old.example', 'trial', null);
      submittedBy('form_gone');

      await guide.logIn(run, passwordLogin);

      expect(await statusOf(run, 'old.example')).toBeNull();
      expect(await statusOf(run)).toBe('trial');
    });
  });

  describe('the saved login rows of a user', () => {
    it('[when]:the rows of a user are listed, [then]:only that user is listed', async () => {
      const other = await seedRun();
      const run = await seedRun();
      await seedRow(run, 'a.example', 'kept');
      await seedRow(run, 'b.example', 'needs_update');
      await seedRow(other, 'a.example', 'kept');

      const rows = await logins.findAllByUserId(run.userId);

      expect(rows.map((row) => row.loginHost).sort()).toEqual(['a.example', 'b.example']);
    });

    it('[when]:all rows of a user are deleted, [then]:only that user is touched', async () => {
      const other = await seedRun();
      const run = await seedRun();
      await seedRow(run, 'a.example', 'kept');
      await seedRow(run, 'b.example', 'needs_update');
      await seedRow(other, 'a.example', 'kept');

      await logins.deleteAllByUserId(run.userId);

      expect(await logins.findAllByUserId(run.userId)).toEqual([]);
      expect(await logins.findAllByUserId(other.userId)).toHaveLength(1);
    });
  });
});
