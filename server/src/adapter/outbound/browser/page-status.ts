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
    } else if (signs.responseStatus === 429) {
      return { status: 'blocked', symptom: 'rate_limited' };
    } else if (signs.responseStatus === 403 || title === 'access denied') {
      return { status: 'blocked', symptom: 'access_denied' };
    } else if (signs.captchaShown) {
      return { status: 'captcha', symptom: 'captcha' };
    } else {
      return { status: 'ok' };
    }
  }
}
