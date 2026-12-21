export interface VaultItemState {
  itemId: string;
  ready: boolean;
  version: number;
  form: { url: string; expiresAt: string } | null;
}

export const LOGIN_VAULT = Symbol('LOGIN_VAULT');

export interface LoginVault {
  openItem(userId: string, loginHost: string, siteName: string): Promise<VaultItemState>;
  reopenForm(userId: string, loginHost: string): Promise<VaultItemState>;
  waitUntilReady(
    userId: string,
    loginHost: string,
    afterVersion: number | null,
    signal: AbortSignal,
  ): Promise<VaultItemState>;
  fill(
    userId: string,
    loginHost: string,
    target: { sessionId: string; pageUrl: string; usernameSelector: string | null; passwordSelector: string },
  ): Promise<'completed' | 'failed' | 'unknown'>;
  deleteItem(userId: string, loginHost: string): Promise<void>;
  listItemHosts(userId: string): Promise<string[]>;
  deleteVault(userId: string): Promise<void>;
}
