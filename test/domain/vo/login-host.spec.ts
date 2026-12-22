import { LoginHost } from '@/domain/vo/login-host.js';

describe('loginHost', () => {
  it.each([
    ['https://example.com/login', 'example.com'],
    ['https://EXAMPLE.com/Login?x=1#y', 'example.com'],
    ['https://example.com:443/login', 'example.com'],
    ['https://www.example.com/', 'example.com'],
    ['https://WWW.Example.com/', 'example.com'],
    ['https://nid.naver.com/nidlogin.login', 'nid.naver.com'],
    ['https://www.www.example.com/', 'www.example.com'],
    ['https://www.nid.naver.com/', 'nid.naver.com'],
  ])('[when]:%s, [then]:the host is %s', (url, host) => {
    expect(LoginHost.fromUrl(url)).toBe(host);
  });

  it.each([
    ['http', 'http://example.com/login'],
    ['a port', 'https://example.com:8443/login'],
    ['user info', 'https://user@example.com/login'],
    ['user info with a password', 'https://user:secret@example.com/login'],
    ['an IPv4 address', 'https://203.0.113.7/login'],
    ['an IPv4 address in hex form', 'https://0x7f.1/login'],
    ['an IPv6 address', 'https://[2001:db8::1]/login'],
    ['another scheme', 'ftp://example.com/'],
    ['a page of the browser', 'about:blank'],
    ['text that is no URL', 'not a url'],
    ['an empty text', ''],
    ['a trailing dot', 'https://example.com./login'],
    ['a tab inside', 'https://exam\tple.com/'],
    ['a space around', ' https://example.com/'],
  ])('[when]:the URL has %s, [then]:there is no login host', (_label, url) => {
    expect(LoginHost.fromUrl(url)).toBeNull();
  });

  it('[when]:the host is an IDN host, [then]:it is written in its ASCII form', () => {
    expect(LoginHost.fromUrl('https://한국.kr/login')).toBe('xn--3e0b707e.kr');
  });
});
