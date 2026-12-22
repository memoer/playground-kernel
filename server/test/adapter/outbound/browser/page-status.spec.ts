import { PageStatusClassifier } from '@/adapter/outbound/browser/page-status.js';

describe('PageStatusClassifier', () => {
  const ok = { responseStatus: 200, title: 'x', proxyErrorHeader: false, navigationFailed: false, captchaShown: false };

  it('[when]:the kernel proxy header is set, [then]:the status is unreachable', () => {
    expect(PageStatusClassifier.classify({ ...ok, proxyErrorHeader: true }).status).toBe('unreachable');
  });

  it('[when]:the title is Access Denied on a 200, [then]:the status is blocked', () => {
    expect(PageStatusClassifier.classify({ ...ok, title: 'Access Denied' })).toEqual({
      status: 'blocked',
      symptom: 'access_denied',
    });
  });

  it('[when]:nothing is wrong, [then]:the status is ok with no symptom', () => {
    expect(PageStatusClassifier.classify(ok)).toEqual({ status: 'ok' });
  });
});
