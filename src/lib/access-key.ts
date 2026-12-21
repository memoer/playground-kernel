import { createHash, randomBytes } from 'node:crypto';

export class AccessKey {
  private static readonly PREFIXES = { staging: 'bak_stg_', production: 'bak_prd_' } as const;
  private static readonly BEARER = /^bearer ([^\s]+)$/i;

  public static generate(appEnv: 'staging' | 'production'): string {
    return `${AccessKey.PREFIXES[appEnv]}${randomBytes(32).toString('base64url')}`;
  }

  public static hash(key: string): string {
    return createHash('sha256').update(key).digest('hex');
  }

  public static fromAuthorizationHeader(header: string | undefined): string | null {
    return header?.match(AccessKey.BEARER)?.[1] ?? null;
  }
}
