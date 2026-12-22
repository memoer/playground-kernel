import { KernelClientFactory } from '@/adapter/outbound/kernel/kernel-client.js';
import { KernelVaults } from '@/adapter/outbound/kernel/kernel-vaults.js';
import { VaultUnavailableError } from '@/application/port/outbound/login-vault.port.js';
import { SettingsModule } from '@/settings.js';
import { StubKernel } from '../../../__support__/stub-kernel.js';

const VAULTS = '/vaults';
const ITEM = '/vaults/user-u1/items/login.example.com';
const OPERATIONS = '/vaults/user-u1/items/login.example.com/operations';
const FORM_URL = 'https://vault.kernel.sh/collect?d=example.com#token=SECRET-TOKEN';
const notFound = { status: 404, body: { message: 'gone' } };

function credential(overrides: { status?: 'pending_collection' | 'ready'; version?: number; form?: boolean } = {}) {
  const status = overrides.status ?? 'pending_collection';
  return {
    status: 200,
    body: {
      id: 'item-1',
      key: 'login.example.com',
      type: 'credential',
      version: overrides.version ?? 1,
      available_operations: [],
      spec: { provider: 'kernel', fields: [] },
      state: {
        provider: 'kernel',
        status,
        fields: { username: { has_value: true, value: 'person@example.com' }, password: { has_value: true } },
      },
      ...(overrides.form === false
        ? {}
        : { action: { name: 'collect', url: FORM_URL, expires_at: '2026-12-21T10:30:00.000Z' } }),
    },
  };
}

const ready = (version = 1) => credential({ status: 'ready', version, form: false });
const fillResult = (status: string) => ({ status: 200, body: { type: 'fill', status, fields: [] } });
const target = {
  sessionId: 'sess-1',
  pageUrl: 'https://example.com/login',
  usernameSelector: '[data-agent-secret="n-username"]',
  passwordSelector: '[data-agent-secret="n-password"]',
};

describe('KernelVaults', () => {
  const stub = new StubKernel();

  beforeAll(async () => {
    await stub.start();
  });
  afterAll(async () => {
    await stub.stop();
  });

  let vaults: KernelVaults;

  beforeEach(() => {
    stub.reset();
    const settings = SettingsModule.read({
      APP_ENV: 'staging',
      DATABASE_URL: 'postgres://unused',
      KERNEL_API_KEY: 'key-1',
      KERNEL_PROJECT_ID: 'project-1',
    });
    vaults = new KernelVaults(KernelClientFactory.create(settings, stub.baseURL), { pollPauseMs: 100 });
    stub.on('POST', VAULTS, { status: 200, body: { id: 'vault-1', name: 'user-u1' } });
  });

  describe('openItem', () => {
    it('[when]:the item is new, [then]:upserts the vault and the item with the contract spec and returns the form', async () => {
      stub.on('PUT', ITEM, credential());

      const state = await vaults.openItem('u1', 'example.com', 'Example');

      expect(stub.called('POST', VAULTS)[0]?.body).toEqual({ name: 'user-u1' });
      expect(stub.called('PUT', ITEM)[0]?.body).toEqual({
        type: 'credential',
        spec: {
          provider: 'kernel',
          description: 'Example',
          domain: 'example.com',
          fields: [
            { name: 'username', type: 'text', label: '아이디', required: true, sensitive: false },
            { name: 'password', type: 'password', label: '비밀번호', required: true, sensitive: true },
          ],
        },
      });
      expect(state).toEqual({
        itemId: 'item-1',
        ready: false,
        version: 1,
        form: { url: FORM_URL, expiresAt: '2026-12-21T10:30:00.000Z' },
      });
    });

    it('[when]:the item is already ready, [then]:returns ready without a form', async () => {
      stub.on('PUT', ITEM, ready(3));

      const state = await vaults.openItem('u1', 'example.com', 'Example');

      expect(state).toEqual({ itemId: 'item-1', ready: true, version: 3, form: null });
    });

    it('[when]:the item exists with another description, [then]:reads the existing item', async () => {
      stub.on('PUT', ITEM, { status: 409, body: { message: 'conflict' } });
      stub.on('GET', ITEM, ready(2));

      const state = await vaults.openItem('u1', 'example.com', 'Other name');

      expect(state.ready).toBe(true);
      expect(state.version).toBe(2);
    });

    it('[when]:the vault limit is reached, [then]:throws vault_limit without the Kernel message', async () => {
      stub.reset();
      stub.on('POST', VAULTS, { status: 403, body: { message: 'vault limit of 3 reached' } });

      const failure = await vaults.openItem('u1', 'example.com', 'Example').catch((error: unknown) => error);

      expect(failure).toBeInstanceOf(VaultUnavailableError);
      expect((failure as VaultUnavailableError).code).toBe('vault_limit');
    });

    it.each([
      { status: 402, code: 'vault_limit', requests: 1 },
      { status: 429, code: 'vault_limit', requests: 3 },
      { status: 500, code: 'kernel_unavailable', requests: 3 },
    ])('[when]:the vault call answers $status, [then]:throws $code', async ({ status, code, requests }) => {
      stub.reset();
      stub.on('POST', VAULTS, { status, body: { message: 'refused' }, headers: { 'retry-after-ms': '1' } });

      const failure = await vaults.openItem('u1', 'example.com', 'Example').catch((error: unknown) => error);

      expect(failure).toBeInstanceOf(VaultUnavailableError);
      expect((failure as VaultUnavailableError).code).toBe(code);
      expect(stub.called('POST', VAULTS)).toHaveLength(requests);
    });

    it('[when]:Kernel is down, [then]:throws kernel_unavailable', async () => {
      stub.on('PUT', ITEM, { status: 500, body: {} });

      const failure = await vaults.openItem('u1', 'example.com', 'Example').catch((error: unknown) => error);

      expect((failure as VaultUnavailableError).code).toBe('kernel_unavailable');
      expect((failure as VaultUnavailableError).cause).toMatchObject({ status: 500 });
    });
  });

  describe('reopenForm', () => {
    it('[when]:a ready item is reopened, [then]:invokes collect and returns the new form', async () => {
      stub.on('POST', OPERATIONS, credential({ status: 'ready', version: 2 }));

      const state = await vaults.reopenForm('u1', 'example.com');

      expect(stub.called('POST', OPERATIONS)[0]?.body).toEqual({ type: 'collect' });
      expect(state.form?.url).toBe(FORM_URL);
      expect(state.version).toBe(2);
    });
  });

  describe('waitUntilReady', () => {
    it('[when]:the item turns ready, [then]:reads with a 60 second wait until then', async () => {
      stub.on('GET', ITEM, credential(), ready());

      const state = await vaults.waitUntilReady('u1', 'example.com', null, new AbortController().signal);

      expect(state.ready).toBe(true);
      const requests = stub.called('GET', ITEM);
      expect(requests).toHaveLength(2);
      expect(requests[0]?.query).toBe('?wait=60');
    });

    it('[when]:a higher version is required, [then]:keeps reading until the version is higher', async () => {
      stub.on('GET', ITEM, ready(1), ready(1), ready(2));

      const state = await vaults.waitUntilReady('u1', 'example.com', 1, new AbortController().signal);

      expect(state.version).toBe(2);
      expect(stub.called('GET', ITEM)).toHaveLength(3);
    });

    it('[when]:a ready item waits for a higher version, [then]:polls without wait and pauses between reads', async () => {
      stub.on('GET', ITEM, ready(1));
      const controller = new AbortController();
      const waiting = vaults.waitUntilReady('u1', 'example.com', 1, controller.signal);
      setTimeout(() => controller.abort(), 450);

      const state = await waiting;

      const requests = stub.called('GET', ITEM);
      expect(state.version).toBe(1);
      expect(requests.length).toBeGreaterThanOrEqual(3);
      expect(requests.length).toBeLessThanOrEqual(6);
      expect(requests.map((request) => request.query)).toEqual(requests.map(() => ''));
    });

    it('[when]:the signal aborts during the pause, [then]:returns at once without another read', async () => {
      const slow = new KernelVaults(
        KernelClientFactory.create(
          SettingsModule.read({
            APP_ENV: 'staging',
            DATABASE_URL: 'postgres://unused',
            KERNEL_API_KEY: 'key-1',
            KERNEL_PROJECT_ID: 'project-1',
          }),
          stub.baseURL,
        ),
        { pollPauseMs: 60_000 },
      );
      stub.on('GET', ITEM, ready(1));
      const controller = new AbortController();
      const waiting = slow.waitUntilReady('u1', 'example.com', 1, controller.signal);
      setTimeout(() => controller.abort(), 100);

      const state = await waiting;

      expect(state.version).toBe(1);
      expect(stub.called('GET', ITEM)).toHaveLength(1);
    });

    it('[when]:the signal aborts during the wait, [then]:returns the not ready state and stops reading', async () => {
      stub.on('GET', ITEM, credential());
      const controller = new AbortController();
      const waiting = vaults.waitUntilReady('u1', 'example.com', null, controller.signal);
      setTimeout(() => controller.abort(), 50);

      const state = await waiting;

      const readsAtAbort = stub.called('GET', ITEM).length;
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(state.ready).toBe(false);
      expect(stub.called('GET', ITEM).length).toBeLessThanOrEqual(readsAtAbort + 1);
    });
  });

  describe('fill', () => {
    it.each(['completed', 'failed', 'unknown'] as const)(
      '[when]:Kernel answers %s, [then]:returns it',
      async (status) => {
        stub.on('POST', OPERATIONS, fillResult(status));

        expect(await vaults.fill('u1', 'example.com', target)).toBe(status);
      },
    );

    it('[when]:a fill is sent, [then]:binds the selectors by field name and sends it once', async () => {
      stub.on('POST', OPERATIONS, { status: 500, body: {} });

      await vaults.fill('u1', 'example.com', target);

      expect(stub.called('POST', OPERATIONS)).toHaveLength(1);
      expect(stub.called('POST', OPERATIONS)[0]?.body).toEqual({
        type: 'fill',
        browser_id: 'sess-1',
        page_url: 'https://example.com/login',
        fields: [
          { field: 'username', selector: target.usernameSelector },
          { field: 'password', selector: target.passwordSelector },
        ],
      });
    });

    it('[when]:there is no username selector, [then]:binds only the password', async () => {
      stub.on('POST', OPERATIONS, fillResult('completed'));

      await vaults.fill('u1', 'example.com', { ...target, usernameSelector: null });

      const body = stub.called('POST', OPERATIONS)[0]?.body as { fields: unknown[] };
      expect(body.fields).toEqual([{ field: 'password', selector: target.passwordSelector }]);
    });

    it('[when]:the connection is cut off, [then]:returns unknown', async () => {
      stub.on('POST', OPERATIONS, 'drop');

      expect(await vaults.fill('u1', 'example.com', target)).toBe('unknown');
    });

    it('[when]:the item or browser is refused, [then]:returns failed', async () => {
      stub.on('POST', OPERATIONS, { status: 409, body: { message: 'not ready' } });

      expect(await vaults.fill('u1', 'example.com', target)).toBe('failed');
    });
  });

  describe('deleteItem', () => {
    it('[when]:the item is missing, [then]:counts as done', async () => {
      stub.on('DELETE', ITEM, notFound);

      await expect(vaults.deleteItem('u1', 'example.com')).resolves.toBeUndefined();
    });

    it('[when]:the item exists, [then]:deletes it', async () => {
      stub.on('DELETE', ITEM, { status: 204 });

      await vaults.deleteItem('u1', 'example.com');

      expect(stub.called('DELETE', ITEM)).toHaveLength(1);
    });

    it('[when]:the caller stops while Kernel hangs, [then]:the call ends with the abort', async () => {
      stub.on('DELETE', ITEM, 'hang');
      const stop = new AbortController();

      const deleting = vaults.deleteItem('u1', 'example.com', stop.signal);
      stop.abort();

      await expect(deleting).rejects.toBeDefined();
    });

    it('[when]:Kernel fails, [then]:throws kernel_unavailable', async () => {
      stub.on('DELETE', ITEM, { status: 500, body: {} });

      await expect(vaults.deleteItem('u1', 'example.com')).rejects.toBeInstanceOf(VaultUnavailableError);
    });
  });

  describe('listItemHosts', () => {
    it('[when]:the vault holds logins and other items, [then]:returns only the login hosts', async () => {
      stub.on('GET', '/vaults/user-u1/items', {
        status: 200,
        body: [{ key: 'login.example.com' }, { key: 'other' }, { key: 'login.shop.example.org' }],
      });

      expect(await vaults.listItemHosts('u1')).toEqual(['example.com', 'shop.example.org']);
    });

    it('[when]:the vault does not exist, [then]:returns nothing', async () => {
      stub.on('GET', '/vaults/user-u1/items', notFound);

      expect(await vaults.listItemHosts('u1')).toEqual([]);
    });
  });

  describe('deleteVault', () => {
    it('[when]:the vault is missing, [then]:counts as done', async () => {
      stub.on('DELETE', '/vaults/user-u1', notFound);

      await expect(vaults.deleteVault('u1')).resolves.toBeUndefined();
    });
  });

  describe('secrets', () => {
    afterEach(() => {
      vi.restoreAllMocks();
    });

    it('[when]:an error is thrown, [then]:neither it nor the logs hold the form link', async () => {
      stub.on('PUT', ITEM, credential());
      const spies = ['log', 'warn', 'error'].map((method) =>
        vi.spyOn(console, method as 'log').mockImplementation(() => {}),
      );
      await vaults.openItem('u1', 'example.com', 'Example');
      stub.reset();
      stub.on('POST', VAULTS, { status: 500, body: { message: FORM_URL } });

      const failure = await vaults.openItem('u1', 'example.com', 'Example').catch((error: unknown) => error);

      expect(JSON.stringify(failure) + String((failure as Error).message)).not.toContain('SECRET-TOKEN');
      expect(spies.flatMap((spy) => spy.mock.calls).join()).not.toContain('SECRET-TOKEN');
    });
  });
});
