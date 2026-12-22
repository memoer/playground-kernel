import { isIP } from 'node:net';

export class LoginHost {
  public static fromUrl(url: string): string | null {
    const oddCharacters = /[\s\p{Cc}]/u;
    if (oddCharacters.test(url)) {
      return null;
    }
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      return null;
    }
    if (parsed.protocol !== 'https:' || parsed.port !== '' || parsed.username !== '' || parsed.password !== '') {
      return null;
    }
    const host = parsed.hostname.toLowerCase();
    if (host === '' || host.endsWith('.') || isIP(host.replace(/^\[|\]$/gu, '')) !== 0) {
      return null;
    }
    const leadingWww = 'www.';
    const bare = host.startsWith(leadingWww) ? host.slice(leadingWww.length) : host;
    return bare === '' ? null : bare;
  }
}
