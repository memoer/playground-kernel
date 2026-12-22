import { DeleteMyLoginsHandler } from '@/application/handler/delete-my-logins.handler.js';
import type { BrowserPages } from '@/application/port/outbound/browser-page.port.js';
import type { LoginVault } from '@/application/port/outbound/login-vault.port.js';
import type { RunPort, RunRecord } from '@/application/port/outbound/run.port.js';
import type { SavedLoginPort } from '@/application/port/outbound/saved-login.port.js';

type Step = 'browser' | 'vault' | 'profile' | 'rows';

function build(options: { activeRunUserIds?: string[]; failAt?: Step; savedUserIds?: string[] } = {}) {
  const calls: string[] = [];
  const state = { failAt: options.failAt as Step | undefined, rows: [...(options.savedUserIds ?? ['u1', 'u2'])] };
  const step = async (name: Step, userId: string) => {
    calls.push(`${name}:${userId}`);
    if (state.failAt === name) {
      throw new Error(`${name} failed`);
    }
  };
  const runs = {
    findActiveByUserId: async (userId: string) =>
      (options.activeRunUserIds ?? []).includes(userId) ? ({ id: 'r1' } as RunRecord) : null,
  } as unknown as RunPort;
  const pages = {
    deleteForUser: (userId: string) => step('browser', userId),
    deleteProfile: (userId: string) => step('profile', userId),
  } as unknown as BrowserPages;
  const vault = { deleteVault: (userId: string) => step('vault', userId) } as unknown as LoginVault;
  const logins = {
    deleteAllByUserId: async (userId: string) => {
      await step('rows', userId);
      state.rows = state.rows.filter((id) => id !== userId);
    },
  } as unknown as SavedLoginPort;
  return { handler: new DeleteMyLoginsHandler(runs, pages, vault, logins), calls, state };
}

describe('DeleteMyLoginsHandler', () => {
  it('[when]:the user has saved logins, [then]:deletes browser, vault, profile and rows in that order', async () => {
    const { handler, calls } = build();

    const result = await handler.handle({ userId: 'u1' });

    expect(result).toEqual({ status: 'deleted' });
    expect(calls).toEqual(['browser:u1', 'vault:u1', 'profile:u1', 'rows:u1']);
  });

  it('[when]:the user has nothing saved, [then]:finishes as deleted', async () => {
    const { handler, state } = build({ savedUserIds: ['u2'] });

    await expect(handler.handle({ userId: 'u1' })).resolves.toEqual({ status: 'deleted' });
    expect(state.rows).toEqual(['u2']);
  });

  it.each<[Step, string[]]>([
    ['browser', ['browser:u1']],
    ['vault', ['browser:u1', 'vault:u1']],
    ['profile', ['browser:u1', 'vault:u1', 'profile:u1']],
    ['rows', ['browser:u1', 'vault:u1', 'profile:u1', 'rows:u1']],
  ])('[when]:the %s step fails, [then]:stops there and keeps the rows', async (failAt, expectedCalls) => {
    const { handler, calls, state } = build({ failAt });

    await expect(handler.handle({ userId: 'u1' })).rejects.toThrow(`${failAt} failed`);

    expect(calls).toEqual(expectedCalls);
    expect(state.rows).toContain('u1');
  });

  it.each<Step>(['browser', 'vault', 'profile', 'rows'])(
    '[when]:a repeat follows a failed %s step, [then]:finishes everything',
    async (failAt) => {
      const { handler, state } = build({ failAt });
      await handler.handle({ userId: 'u1' }).catch(() => undefined);
      state.failAt = undefined;

      const result = await handler.handle({ userId: 'u1' });

      expect(result).toEqual({ status: 'deleted' });
      expect(state.rows).not.toContain('u1');
    },
  );

  it('[when]:a run of the user is active, [then]:refuses and deletes nothing', async () => {
    const { handler, calls } = build({ activeRunUserIds: ['u1'] });

    await expect(handler.handle({ userId: 'u1' })).resolves.toEqual({ status: 'run_in_progress' });
    expect(calls).toEqual([]);
  });

  it("[when]:the user deletes, [then]:another user's data is untouched", async () => {
    const { handler, calls, state } = build({ activeRunUserIds: ['u2'] });

    await handler.handle({ userId: 'u1' });

    expect(calls.every((call) => call.endsWith(':u1'))).toBe(true);
    expect(state.rows).toEqual(['u2']);
  });
});
