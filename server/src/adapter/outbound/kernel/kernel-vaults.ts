import { setTimeout as pause } from 'node:timers/promises';
import Kernel from '@onkernel/sdk';
import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  VaultUnavailableError,
  type LoginVault,
  type VaultFillTarget,
  type VaultItemState,
} from '@/application/port/outbound/login-vault.port.js';
import { KERNEL_CLIENT } from './kernel-client.js';
import { KernelUserResources } from './kernel-user-resources.js';

@Injectable()
export class KernelVaults implements LoginVault {
  public constructor(
    @Inject(KERNEL_CLIENT) private readonly client: Kernel,
    @Optional() private readonly options: { pollPauseMs?: number } = {},
  ) {}

  public async ensureVault(userId: string, signal?: AbortSignal): Promise<string> {
    const name = KernelUserResources.nameOf(userId);
    const vault = await this.client.vaults.upsert({ name }, { signal });
    return vault.id;
  }

  public async openItem(userId: string, loginHost: string, siteName: string): Promise<VaultItemState> {
    const name = KernelUserResources.nameOf(userId);
    const key = KernelVaults.itemKey(loginHost);
    try {
      await this.ensureVault(userId);
    } catch (error) {
      const limited =
        error instanceof Kernel.PermissionDeniedError ||
        error instanceof Kernel.RateLimitError ||
        (error instanceof Kernel.APIError && error.status === 402);
      if (!(error instanceof Kernel.APIError)) {
        throw error;
      }
      throw new VaultUnavailableError(limited ? 'vault_limit' : 'kernel_unavailable', { cause: error });
    }
    try {
      const item = await this.client.vaults.items.upsert(key, {
        id_or_name: name,
        type: 'credential',
        spec: {
          provider: 'kernel',
          description: siteName,
          domain: loginHost,
          fields: [
            { name: 'username', type: 'text', label: '아이디', required: true, sensitive: false },
            { name: 'password', type: 'password', label: '비밀번호', required: true, sensitive: true },
          ],
        },
      });
      return KernelVaults.toState(item);
    } catch (error) {
      if (error instanceof Kernel.ConflictError) {
        return this.read(name, key, undefined);
      }
      throw KernelVaults.unavailable(error);
    }
  }

  public async reopenForm(userId: string, loginHost: string): Promise<VaultItemState> {
    try {
      const item = await this.client.vaults.items.performOperation(KernelVaults.itemKey(loginHost), {
        id_or_name: KernelUserResources.nameOf(userId),
        type: 'collect',
      });
      return KernelVaults.toState(item as Kernel.Vaults.VaultItem);
    } catch (error) {
      throw KernelVaults.unavailable(error);
    }
  }

  public async waitUntilReady(
    userId: string,
    loginHost: string,
    afterVersion: number | null,
    signal: AbortSignal,
  ): Promise<VaultItemState> {
    const name = KernelUserResources.nameOf(userId);
    const key = KernelVaults.itemKey(loginHost);
    const waitSeconds = afterVersion === null ? 60 : undefined;
    let latest: VaultItemState | null = null;
    for (;;) {
      if (signal.aborted) {
        return latest ?? this.read(name, key, undefined);
      }
      try {
        latest = await this.read(name, key, waitSeconds, signal);
      } catch (error) {
        if (signal.aborted) {
          return latest ?? this.read(name, key, undefined);
        }
        throw error;
      }
      if (latest.ready && (afterVersion === null || latest.version > afterVersion)) {
        return latest;
      }
      if (afterVersion !== null) {
        await pause(this.options.pollPauseMs ?? 2_000, undefined, { signal }).catch(() => undefined);
      }
    }
  }

  public async fill(
    userId: string,
    loginHost: string,
    target: VaultFillTarget,
  ): Promise<'completed' | 'failed' | 'unknown'> {
    const fields = [
      ...(target.usernameSelector ? [{ field: 'username', selector: target.usernameSelector }] : []),
      { field: 'password', selector: target.passwordSelector },
    ];
    try {
      const result = await this.client.vaults.items.performOperation(
        KernelVaults.itemKey(loginHost),
        {
          id_or_name: KernelUserResources.nameOf(userId),
          type: 'fill',
          browser_id: target.sessionId,
          page_url: target.pageUrl,
          fields,
        },
        { maxRetries: 0 },
      );
      if ('type' in result && result.type === 'fill') {
        return result.status;
      }
      return 'unknown';
    } catch (error) {
      if (!(error instanceof Kernel.APIError)) {
        throw error;
      }
      const refused = typeof error.status === 'number' && error.status < 500;
      return refused && error.status !== 429 ? 'failed' : 'unknown';
    }
  }

  public async deleteItem(userId: string, loginHost: string, signal?: AbortSignal): Promise<void> {
    try {
      await this.client.vaults.items.delete(
        KernelVaults.itemKey(loginHost),
        { id_or_name: KernelUserResources.nameOf(userId) },
        { signal },
      );
    } catch (error) {
      if (!KernelUserResources.isNotFound(error)) {
        throw KernelVaults.unavailable(error);
      }
    }
  }

  public async listItemHosts(userId: string, signal?: AbortSignal): Promise<string[]> {
    const prefix = 'login.';
    try {
      const items = await this.client.vaults.items.list(KernelUserResources.nameOf(userId), { signal });
      return items.filter((item) => item.key.startsWith(prefix)).map((item) => item.key.slice(prefix.length));
    } catch (error) {
      if (KernelUserResources.isNotFound(error)) {
        return [];
      }
      throw KernelVaults.unavailable(error);
    }
  }

  public async deleteVault(userId: string): Promise<void> {
    try {
      await this.client.vaults.delete(KernelUserResources.nameOf(userId));
    } catch (error) {
      if (!KernelUserResources.isNotFound(error)) {
        throw KernelVaults.unavailable(error);
      }
    }
  }

  private static unavailable(error: unknown): VaultUnavailableError {
    if (error instanceof VaultUnavailableError) {
      return error;
    } else if (!(error instanceof Kernel.APIError)) {
      throw error;
    } else {
      return new VaultUnavailableError('kernel_unavailable', { cause: error });
    }
  }

  private static toState(item: Kernel.Vaults.VaultItem): VaultItemState {
    if (item.type !== 'credential' || item.state.provider !== 'kernel') {
      throw new VaultUnavailableError('kernel_unavailable');
    }
    const action = item.action;
    return {
      itemId: item.id,
      ready: item.state.status === 'ready',
      version: item.version,
      form: action?.name === 'collect' ? { url: action.url, expiresAt: action.expires_at } : null,
    };
  }

  private static itemKey(loginHost: string): string {
    return `login.${loginHost}`;
  }

  private async read(
    name: string,
    key: string,
    wait: number | undefined,
    signal?: AbortSignal,
  ): Promise<VaultItemState> {
    try {
      const item = await this.client.vaults.items.retrieve(
        key,
        { id_or_name: name, wait },
        signal ? { signal, timeout: ((wait ?? 0) + 20) * 1000 } : {},
      );
      return KernelVaults.toState(item);
    } catch (error) {
      throw KernelVaults.unavailable(error);
    }
  }
}
