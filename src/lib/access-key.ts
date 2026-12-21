import { createHash, randomBytes } from 'node:crypto';

export class AccessKey {
  public static generate(appEnv: 'staging' | 'production'): string {
    const prefixes = { staging: 'bak_stg_', production: 'bak_prd_' } as const;
    return `${prefixes[appEnv]}${randomBytes(32).toString('base64url')}`;
  }

  public static hash(key: string): string {
    return createHash('sha256').update(key).digest('hex');
  }

  public static fromAuthorizationHeader(header: string | undefined): string | null {
    const bearer = /^bearer ([^\s]+)$/i;
    return header?.match(bearer)?.[1] ?? null;
  }
}
