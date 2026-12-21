import type { PageView } from '@/application/port/outbound/browser-page.port.js';

export interface PageSigns {
  responseStatus: number;
  title: string;
  proxyErrorHeader: boolean;
  navigationFailed: boolean;
  captchaShown: boolean;
}

export class PageStatusClassifier {
  public static classify(signs: PageSigns): Pick<PageView, 'status' | 'symptom'> {
    const title = signs.title.trim().toLowerCase();

    if (signs.proxyErrorHeader || signs.navigationFailed || title === 'proxy error') {
      return { status: 'unreachable' };
    }
    if (signs.responseStatus === 429) {
      return { status: 'blocked', symptom: 'rate_limited' };
    }
    if (signs.responseStatus === 403 || title === 'access denied') {
      return { status: 'blocked', symptom: 'access_denied' };
    }
    if (signs.captchaShown) {
      return { status: 'captcha', symptom: 'captcha' };
    }
    return { status: 'ok' };
  }
}
