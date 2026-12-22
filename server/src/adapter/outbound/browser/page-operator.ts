import { setTimeout } from 'node:timers/promises';
import { Logger } from '@nestjs/common';
import { z } from 'zod';
import type {
  ActionResult,
  BrowserPage,
  ElementFacts,
  PageDialog,
  PageView,
  ScreenPoint,
} from '@/application/port/outbound/browser-page.port.js';
import { PageReadError } from '@/application/port/outbound/page-read-error.js';
import { SecretOnPageError } from '@/application/port/outbound/secret-on-page-error.js';
import type { BrowserSession, CodeResult } from './browser-driver.js';
import { IS_GUARDED } from './guarded-fields.js';
import { PageReader } from './page-reader.js';
import { PageStatusClassifier } from './page-status.js';
import { RemoteValue } from './remote-value.js';

type AcceptDialog = PageDialog | 'any' | undefined;

const navigationSchema = z.object({ failed: z.boolean(), responseStatus: z.number(), proxyErrorHeader: z.boolean() });
type Navigation = z.infer<typeof navigationSchema>;

const dialogSchema = z.object({ type: z.enum(['alert', 'confirm', 'prompt', 'beforeunload']), message: z.string() });
const attemptSchema = z.object({
  dialogs: z.array(dialogSchema),
  error: z.string().nullable(),
  stage: z.enum(['check', 'act']),
});

const elementFactsSchema = z
  .object({
    name: z.string(),
    tag: z.string(),
    role: z.string().nullable(),
    inputType: z.string().nullable(),
    href: z.string().nullable(),
    formMethod: z.enum(['get', 'post']).nullable(),
    formAction: z.string().nullable(),
    isSearch: z.boolean(),
    isGuarded: z.boolean(),
    pageUrl: z.string(),
  })
  .nullable();

interface PageState {
  tabs: number;
  fingerprint: string;
}

interface OperatorTimes {
  navigationMs: number;
  actionMs: number;
  changeWaitMs: number;
  changePollMs: number;
}

export class PageOperator implements Omit<BrowserPage, 'read' | 'look'> {
  private static readonly RENDERED_CHILDREN_OF = `(node) => {
    if (node.shadowRoot) {
      return Array.from(node.shadowRoot.childNodes);
    } else if (node.tagName === 'SLOT' && node.assignedNodes().length > 0) {
      return node.assignedNodes();
    } else {
      return Array.from(node.childNodes);
    }
  }`;

  private static readonly FACTS_OF_ELEMENT = String.raw`(el, attributesOnly) => {
    const clean = (value) => String(value || '').replace(/\s+/g, ' ').trim();
    const tag = el.tagName.toLowerCase();
    const type = tag === 'input' || tag === 'button' ? String(el.type || '').toLowerCase() : null;
    const hidden = (node) => {
      const style = getComputedStyle(node);
      return style.display === 'none' || style.visibility === 'hidden' || node.getAttribute('aria-hidden') === 'true';
    };
    const childrenOf = ${PageOperator.RENDERED_CHILDREN_OF};
    const textOf = (node, depth) => {
      if (node.nodeType === 3) {
        return node.textContent;
      } else if (node.nodeType !== 1 || depth > 12 || hidden(node)) {
        return '';
      } else if (node.tagName === 'IMG') {
        return node.getAttribute('alt') || '';
      }

      let text = '';
      for (const child of childrenOf(node)) {
        const inline = child.nodeType !== 1 || getComputedStyle(child).display.startsWith('inline');
        text += textOf(child, depth + 1) + (inline ? '' : ' ');
      }
      return text;
    };
    const named = (ids) =>
      ids.split(/\s+/).map((id) => document.getElementById(id)).filter(Boolean).map((node) => textOf(node, 0)).join(' ');

    const labelledBy = el.getAttribute('aria-labelledby') || '';
    let name = clean(named(labelledBy));
    name = name || clean(el.getAttribute('aria-label'));
    if (!name && el.labels && el.labels.length > 0) {
      name = clean(Array.from(el.labels).map((label) => textOf(label, 0)).join(' '));
    }
    if (!name && (tag === 'img' || (tag === 'input' && type === 'image'))) {
      name = clean(el.getAttribute('alt'));
    }
    if (!name && tag === 'input' && ['submit', 'button', 'reset'].includes(type)) {
      name = clean(el.getAttribute('value'));
    }
    if (!name && !attributesOnly && !['input', 'select', 'textarea'].includes(tag)) {
      name = clean(textOf(el, 0));
    }
    name = name || clean(el.getAttribute('title'));
    if (!name && (tag === 'input' || tag === 'textarea')) {
      name = clean(el.getAttribute('placeholder'));
    }
    name = name.slice(0, 200);

    const implicitRoles = { a: el.hasAttribute('href') ? 'link' : null, button: 'button', select: el.multiple || el.size > 1 ? 'listbox' : 'combobox', textarea: 'textbox' };
    const inputRoles = { button: 'button', submit: 'button', reset: 'button', image: 'button', checkbox: 'checkbox', radio: 'radio', search: 'searchbox', range: 'slider', number: 'spinbutton' };
    const textTypes = ['text', 'email', 'tel', 'url'];
    let role = clean(el.getAttribute('role')).split(' ')[0].toLowerCase() || null;
    if (!role && tag === 'input') {
      role = inputRoles[type] || (textTypes.includes(type) ? 'textbox' : null);
    }
    role = role || implicitRoles[tag] || null;

    const form = el.closest('form');
    const submitter = tag === 'button' || (tag === 'input' && ['submit', 'image'].includes(type));
    let formMethod = null;
    let formAction = null;
    if (form) {
      const own = submitter ? clean(el.getAttribute('formmethod')).toLowerCase() : '';
      const raw = own || clean(form.getAttribute('method')).toLowerCase();
      formMethod = raw === 'post' ? 'post' : raw === 'dialog' ? null : 'get';
      const ownAction = submitter ? el.getAttribute('formaction') : null;
      try {
        formAction = new URL(ownAction || form.getAttribute('action') || '', document.baseURI).href;
      } catch {
        formAction = null;
      }
    }

    let href = null;
    if (tag === 'a' && el.hasAttribute('href')) {
      try {
        href = new URL(el.getAttribute('href'), document.baseURI).href;
      } catch {
        href = el.getAttribute('href');
      }
    }

    const fieldName = clean(el.getAttribute('name')).toLowerCase();
    const isSearch =
      type === 'search' ||
      role === 'searchbox' ||
      el.getAttribute('enterkeyhint') === 'search' ||
      Boolean(el.closest('[role="search"], search')) ||
      (tag === 'input' && ['q', 'query', 'search', 'keyword', 'kw'].includes(fieldName));

    const isGuarded = (${IS_GUARDED})(el);

    return { name, tag, role, inputType: type, href, formMethod, formAction, isSearch, isGuarded };
  }`;

  private readonly logger = new Logger(PageOperator.name);
  private readonly times: OperatorTimes;

  public constructor(
    private readonly session: BrowserSession,
    private readonly reader: PageReader,
    times: Partial<OperatorTimes> = {},
  ) {
    const defaultTimes: OperatorTimes = {
      navigationMs: 20_000,
      actionMs: 5_000,
      changeWaitMs: 3_000,
      changePollMs: 300,
    };
    this.times = { ...defaultTimes, ...times };
  }

  public async open(url: string): Promise<PageView> {
    const navigation = await this.navigate(url);
    if (navigation.failed) {
      return { status: 'unreachable', url, title: '', text: '', part: 1, parts: 1, links: [] };
    }
    const view = await this.reader.read(1);
    if (view.status === 'secret_on_page') {
      return view;
    }
    const status = PageStatusClassifier.classify({
      responseStatus: navigation.responseStatus,
      title: view.title,
      proxyErrorHeader: navigation.proxyErrorHeader,
      navigationFailed: view.status === 'unreachable',
      captchaShown: view.status === 'captcha',
    });
    return { ...view, status: status.status, symptom: status.symptom };
  }

  public async currentUrl(): Promise<string> {
    return this.evaluate(z.string(), 'return page.url();');
  }

  public async inspect(ref: string): Promise<ElementFacts | null> {
    return this.evaluate(
      elementFactsSchema,
      `
      const locator = ${PageOperator.locator(ref)};
      if ((await locator.count()) === 0) {
        return null;
      }
      const facts = await locator.first().evaluate(${PageOperator.FACTS_OF_ELEMENT}, undefined, { timeout: ${this.times.actionMs} });
      return { ...facts, pageUrl: page.url() };
    `,
    );
  }

  public async inspectAt(x: number, y: number): Promise<ElementFacts | null> {
    const hitAt = `({ x, y }) => {
    let hit = document.elementFromPoint(x, y);
    while (hit && hit.shadowRoot) {
      const inner = hit.shadowRoot.elementFromPoint(x, y);
      if (!inner || inner === hit) {
        break;
      }
      hit = inner;
    }

    const range = document.createRange();
    const slotted = Array.from(hit ? hit.childNodes : []).find((node) => {
      if (node.nodeType !== 3 || !node.assignedSlot) {
        return false;
      }
      range.selectNodeContents(node);
      return Array.from(range.getClientRects()).some(
        (box) => x >= box.left && x <= box.right && y >= box.top && y <= box.bottom,
      );
    });
    return slotted ? slotted.assignedSlot : hit;
  }`;
    const pointInFrame = `(frame, { x, y }) => {
    const box = frame.getBoundingClientRect();
    const style = getComputedStyle(frame);
    const scaleOf = (shown, laidOut) => (shown > 0 && laidOut > 0 ? shown / laidOut : 1);
    return {
      x: (x - box.left) / scaleOf(box.width, frame.offsetWidth) - frame.clientLeft - parseFloat(style.paddingLeft),
      y: (y - box.top) / scaleOf(box.height, frame.offsetHeight) - frame.clientTop - parseFloat(style.paddingTop),
    };
  }`;
    const factsOfTarget = `(hit) => {
    const factsOfElement = ${PageOperator.FACTS_OF_ELEMENT};
    const chain = [];
    for (let node = hit; node; node = node.assignedSlot || node.parentElement || node.getRootNode().host) {
      chain.push(node);
    }

    const controlSelector =
      'a[href], button, input, select, textarea, summary, label, option, [contenteditable=""], [contenteditable="true"], ' +
      '[role="button"], [role="link"], [role="tab"], [role="menuitem"], [role="menuitemcheckbox"], [role="menuitemradio"], ' +
      '[role="option"], [role="treeitem"], [role="checkbox"], [role="radio"], [role="switch"]';
    const pressable = chain.find((node) => node.matches(controlSelector + ', [onclick]'));
    const control = pressable && pressable.tagName === 'LABEL' ? pressable.control : null;

    const isPointer = (node) => getComputedStyle(node).cursor === 'pointer';
    const pointed = chain.find((node, index) => {
      const parent = chain[index + 1];
      const isPage = node === document.body || node === document.documentElement;
      return !isPage && isPointer(node) && !(parent && isPointer(parent));
    });

    const childrenOf = ${PageOperator.RENDERED_CHILDREN_OF};
    const leaf = childrenOf(hit).every((node) => node.nodeType !== 1) ? hit : null;
    const target = control || pressable || pointed || leaf;
    if (!target) {
      const facts = factsOfElement(hit);
      const isPage = hit === document.body || hit === document.documentElement;
      const name = !isPage && facts.name.length <= 60 ? facts.name : '';
      return { ...facts, name, href: null, formMethod: null, formAction: null };
    }

    const facts = factsOfElement(target);
    if (target === control || target.matches(controlSelector)) {
      return facts;
    }
    const part = chain
      .slice(0, chain.indexOf(target))
      .map((node) => factsOfElement(node, node !== leaf).name)
      .find((name) => name !== '');
    if (!part || facts.name.startsWith(part)) {
      return facts;
    }
    const name = facts.name ? part + ' (' + facts.name + ')' : part;
    return { ...facts, name: name.slice(0, 200) };
  }`;
    const frameDepthLimit = 5;
    return this.evaluate(
      elementFactsSchema,
      `
      let point = ${JSON.stringify({ x, y })};
      let hit = (await page.evaluateHandle(${hitAt}, point)).asElement();
      if (hit === null) {
        return null;
      }
      for (let depth = 0; depth < ${frameDepthLimit}; depth += 1) {
        const frame = await hit.contentFrame();
        if (frame === null) {
          break;
        }
        point = await hit.evaluate(${pointInFrame}, point);
        const inner = (await frame.evaluateHandle(${hitAt}, point)).asElement();
        if (inner === null) {
          break;
        }
        hit = inner;
      }
      const facts = await hit.evaluate(${factsOfTarget});
      return { ...facts, pageUrl: page.url() };
    `,
    );
  }

  public async click(ref: string, acceptDialog?: PageDialog | 'any'): Promise<ActionResult> {
    const before = await this.stateOf();
    const trial = await this.session.execute(
      `
      const locator = ${PageOperator.locator(ref)};
      if ((await locator.count()) === 0) {
        return false;
      }
      await locator.first().click({ trial: true, timeout: ${this.times.actionMs} });
      return true;
    `,
      { repeatable: true },
    );
    if (!trial.ok || trial.value !== true) {
      return this.notStarted();
    }
    const attempt = await this.attempt(
      `
      let stage = 'act';
      try {
        await ${PageOperator.locator(ref)}.first().click({ timeout: ${this.times.actionMs} });
        return { dialogs, error: null, stage };
      } catch (error) {
        return { dialogs, error: String(error && error.message).slice(0, 200), stage };
      } finally {
        page.off('dialog', handler);
      }
    `,
      acceptDialog,
    );
    return this.finish(before, attempt);
  }

  public async type(
    ref: string,
    text: string,
    pressEnter: boolean,
    acceptDialog?: PageDialog | 'any',
  ): Promise<ActionResult> {
    const facts = await this.inspect(ref);
    if (facts === null || facts.isGuarded) {
      return this.notStarted();
    }
    const before = await this.stateOf();
    const attempt = await this.attempt(
      `
      let stage = 'check';
      const field = ${PageOperator.locator(ref)}.first();
      try {
        await field.fill(${JSON.stringify(text)}, { timeout: ${this.times.actionMs} });
        stage = 'act';
        if (${pressEnter}) {
          await field.press('Enter', { timeout: ${this.times.actionMs} });
        }
        return { dialogs, error: null, stage };
      } catch (error) {
        return { dialogs, error: String(error && error.message).slice(0, 200), stage };
      } finally {
        page.off('dialog', handler);
      }
    `,
      acceptDialog,
    );
    return this.finish(before, attempt);
  }

  public async clickAt(x: number, y: number, text: string | null): Promise<ActionResult> {
    return this.useMouse(async () => {
      const clicked = await this.session.clickMouse(x, y);
      if (!clicked.ok || text === null) {
        return clicked;
      }
      return this.session.typeText(text);
    });
  }

  public async drag(from: ScreenPoint, to: ScreenPoint): Promise<ActionResult> {
    return this.useMouse(() => this.session.dragMouse(from, to));
  }

  public async scroll(x: number, y: number, steps: number): Promise<string> {
    const scrolled = await this.session.scrollMouse(x, y, steps);
    if (!scrolled.ok) {
      throw new PageReadError(scrolled.code);
    }
    return this.reader.look();
  }

  private static locator(ref: string): string {
    return `page.locator(${JSON.stringify(`aria-ref=${ref}`)})`;
  }

  private async navigate(url: string): Promise<Navigation> {
    const timeout = this.times.navigationMs;
    const result = await this.session.execute(
      `
      try {
        const response = await page.goto(${JSON.stringify(url)}, { waitUntil: 'domcontentloaded', timeout: ${timeout} });
        const header = response ? await response.headerValue('x-kernel-proxy-error') : null;
        return { failed: false, responseStatus: response ? response.status() : 0, proxyErrorHeader: header !== null };
      } catch {
        return { failed: true, responseStatus: 0, proxyErrorHeader: false };
      }
    `,
      { repeatable: true },
    );
    if (result.ok) {
      return RemoteValue.parse(navigationSchema, result.value);
    } else if (result.code === 'page_timeout') {
      return { failed: true, responseStatus: 0, proxyErrorHeader: false };
    } else {
      throw new PageReadError(result.code);
    }
  }

  private async evaluate<T>(schema: z.ZodType<T>, code: string): Promise<T> {
    const result = await this.session.execute(code, { repeatable: true });
    if (!result.ok) {
      throw new PageReadError(result.code);
    }
    return RemoteValue.parse(schema, result.value);
  }

  private attempt(body: string, acceptDialog: AcceptDialog): Promise<CodeResult> {
    const dialogHandler = `
    const dialogs = [];
    const handler = async (dialog) => {
      const seen = { type: dialog.type(), message: dialog.message() };
      dialogs.push(seen);
      const automatic = seen.type === 'alert' || seen.type === 'beforeunload';
      const approved = accept === 'any' || (accept !== null && accept.type === seen.type && accept.message === seen.message);
      await (automatic || approved ? dialog.accept() : dialog.dismiss());
    };
    page.on('dialog', handler);
  `;
    return this.session.execute(`
      const accept = ${JSON.stringify(acceptDialog ?? null)};
      ${dialogHandler}
      ${body}
    `);
  }

  private async useMouse(action: () => Promise<CodeResult>): Promise<ActionResult> {
    const before = await this.stateOf();
    const result = await action();
    return this.report(before, result.ok ? 'done' : 'unknown', undefined);
  }

  private async finish(before: PageState, result: CodeResult): Promise<ActionResult> {
    if (!result.ok) {
      return this.report(before, 'unknown', undefined);
    }
    const attempt = RemoteValue.parse(attemptSchema, result.value);
    const dialog =
      attempt.dialogs.find((seen) => seen.type === 'confirm' || seen.type === 'prompt') ?? attempt.dialogs[0];
    if (attempt.error === null) {
      return this.report(before, 'done', dialog);
    }
    const outcome = attempt.stage === 'check' ? 'not_started' : 'unknown';
    return this.report(before, outcome, dialog);
  }

  private async report(
    before: PageState,
    outcome: ActionResult['outcome'],
    dialog: PageDialog | undefined,
  ): Promise<ActionResult> {
    const view = await this.waitForChange(before);
    const shown = dialog ? { dialog } : {};
    if (view) {
      return { outcome, changed: true, view, ...shown };
    }
    return { outcome, changed: false, ...shown, ...(await this.screenshot()) };
  }

  private async notStarted(): Promise<ActionResult> {
    return { outcome: 'not_started', changed: false, ...(await this.screenshot()) };
  }

  private async screenshot(): Promise<{ screenshot?: string }> {
    try {
      return { screenshot: await this.reader.look() };
    } catch (error) {
      if (error instanceof SecretOnPageError || error instanceof PageReadError) {
        return {};
      }
      throw error;
    }
  }

  private async stateOf(): Promise<PageState> {
    const tabs = await this.evaluate(z.number(), 'return context.pages().length;');
    return { tabs, fingerprint: await this.reader.fingerprint() };
  }

  private async waitForChange(before: PageState): Promise<PageView | null> {
    const deadline = Date.now() + this.times.changeWaitMs;
    try {
      while (Date.now() < deadline) {
        await setTimeout(this.times.changePollMs, undefined, { signal: this.session.signal });
        await this.activateNewTab(before.tabs);
        if ((await this.stateOf()).fingerprint !== before.fingerprint) {
          return await this.reader.read(1);
        }
      }
    } catch (error) {
      if (!(error instanceof PageReadError)) {
        throw error;
      }
      this.logger.warn(`Waiting for the page to change failed: ${error.code}`);
    }
    return null;
  }

  private async activateNewTab(knownTabs: number): Promise<void> {
    await this.evaluate(
      z.number(),
      `
      const tabs = context.pages();
      if (tabs.length > ${knownTabs}) {
        await tabs[tabs.length - 1].bringToFront();
      }
      return tabs.length;
    `,
    );
  }
}
