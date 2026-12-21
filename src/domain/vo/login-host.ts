import { isIP } from 'node:net';

const ODD_CHARACTERS = /[\s\p{Cc}]/u;
const LEADING_WWW = 'www.';

export function loginHost(url: string): string | null {
  if (ODD_CHARACTERS.test(url)) {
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
  const bare = host.startsWith(LEADING_WWW) ? host.slice(LEADING_WWW.length) : host;
  return bare === '' ? null : bare;
}
