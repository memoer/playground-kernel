import type { TemporaryLink } from './browser-page.port.js';

export const LOGIN_VAULT = Symbol('LOGIN_VAULT');

export class VaultUnavailableError extends Error {
  public constructor(
    public readonly code: 'kernel_unavailable' | 'vault_limit',
    options?: ErrorOptions,
  ) {
    super(code, options);
  }
}

export interface VaultItemState {
  itemId: string;
  ready: boolean;
  version: number;
  form: TemporaryLink | null;
}

export interface VaultFillTarget {
  sessionId: string;
  pageUrl: string;
  usernameSelector: string | null;
  passwordSelector: string;
}

export interface VaultFiller {
  fill(userId: string, loginHost: string, target: VaultFillTarget): Promise<'completed' | 'failed' | 'unknown'>;
}

export interface LoginVault extends VaultFiller {
  openItem(userId: string, loginHost: string, siteName: string): Promise<VaultItemState>;
  reopenForm(userId: string, loginHost: string): Promise<VaultItemState>;
  waitUntilReady(
    userId: string,
    loginHost: string,
    afterVersion: number | null,
    signal: AbortSignal,
  ): Promise<VaultItemState>;
  deleteItem(userId: string, loginHost: string, signal?: AbortSignal): Promise<void>;
  listItemHosts(userId: string, signal?: AbortSignal): Promise<string[]>;
  deleteVault(userId: string): Promise<void>;
}
