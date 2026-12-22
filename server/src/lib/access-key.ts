import { createHash } from 'node:crypto';

export class AccessKey {
  public static hash(key: string): string {
    return createHash('sha256').update(key).digest('hex');
  }

  public static fromAuthorizationHeader(header: string | undefined): string | null {
    const bearer = /^bearer ([^\s]+)$/i;
    return header?.match(bearer)?.[1] ?? null;
  }
}
