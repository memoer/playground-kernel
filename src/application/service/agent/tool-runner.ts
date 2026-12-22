import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  BROWSER_PAGES,
  BrowserRestartedError,
  PageReadError,
  SecretOnPageError,
  type ActionResult,
  type BrowserPage,
  type BrowserPages,
  type ElementFacts,
  type PageDialog,
  type PageView,
} from '@/application/port/outbound/browser-page.port.js';
import type { ToolContent } from '@/application/port/outbound/model-session.port.js';
import type { BlockSymptom, RunResult } from '@/domain/enums/run-outcome.js';
import { RunCancelledError, type RunContext } from '../run/run-context.js';
import {
  LOGIN_DESK,
  RUN_EVENTS,
  SITE_DIRECTORY,
  USER_QUESTIONS,
  type LoginDesk,
  type RunEvents,
  type SiteDirectory,
  type UserQuestions,
} from './collaborators.js';
import type { SentenceKey } from './agent-texts.js';
import { PermissionPolicy, type PermissionAction, type PermissionDecision } from './permission-policy.js';
import { TOOL_INPUTS, type ToolInput, type ToolName } from './tools.js';

export interface ToolOutcome {
  content: ToolContent[];
  isError: boolean;
  finish?: { answer: string; result: RunResult };
}

export interface ToolRunnerDeps {
  page: BrowserPage;
  policy: PermissionPolicy;
  questions: UserQuestions;
  events: RunEvents;
  sites: SiteDirectory;
  login: LoginDesk;
}

type ResultCode =
  | 'USER_REJECTED'
  | 'URL_NOT_ALLOWED'
  | 'SITE_NOT_CONFIRMED'
  | 'SITE_BLOCKED'
  | 'SITE_UNREACHABLE'
  | 'CAPTCHA_ON_PAGE'
  | 'SECRET_ON_PAGE'
  | 'PASSWORD_FIELD'
  | 'ELEMENT_NOT_FOUND'
  | 'OUTCOME_UNKNOWN'
  | 'BROWSER_RESTARTED'
  | 'INVALID_INPUT';

type Handler = (input: never) => Promise<ToolOutcome>;

@Injectable()
export class ToolRunners {
  public constructor(
    @Inject(BROWSER_PAGES) private readonly pages: BrowserPages,
    private readonly policy: PermissionPolicy,
    @Inject(USER_QUESTIONS) private readonly questions: UserQuestions,
    @Inject(RUN_EVENTS) private readonly events: RunEvents,
    @Inject(SITE_DIRECTORY) private readonly sites: SiteDirectory,
    @Inject(LOGIN_DESK) private readonly login: LoginDesk,
  ) {}

  public forRun(run: RunContext): ToolRunner {
    return new ToolRunner(run, {
      page: this.pages.forRun(run),
      policy: this.policy,
      questions: this.questions,
      events: this.events,
      sites: this.sites,
      login: this.login,
    });
  }
}

export class ToolRunner {
  private readonly logger = new Logger(ToolRunner.name);
  private readonly seenUrls = new Set<string>();
  private readonly blockedHosts = new Set<string>();
  private lastBlockedHost: string | null = null;
  private unknownOutcome = false;
  private step: string | null = null;
  private readonly handlers: Record<ToolName, Handler> = {
    find_site: (input: ToolInput<'find_site'>) => this.findSite(input),
    confirm_site: (input: ToolInput<'confirm_site'>) => this.confirmSite(input),
    open_url: (input: ToolInput<'open_url'>) => this.openUrl(input),
    read_page: (input: ToolInput<'read_page'>) => this.readPage(input),
    look: () => this.look(),
    click: (input: ToolInput<'click'>) => this.click(input),
    type: (input: ToolInput<'type'>) => this.type(input),
    click_at: (input: ToolInput<'click_at'>) => this.clickAt(input),
    drag: (input: ToolInput<'drag'>) => this.drag(input),
    scroll: (input: ToolInput<'scroll'>) => this.scroll(input),
    log_in: (input: ToolInput<'log_in'>) => this.logIn(input),
    confirm_login: (input: ToolInput<'confirm_login'>) => this.confirmLogin(input),
    ask_user: (input: ToolInput<'ask_user'>) => this.askUser(input),
    show_screen: (input: ToolInput<'show_screen'>) => this.showScreen(input),
    hand_over: (input: ToolInput<'hand_over'>) => this.handOver(input),
    finish: (input: ToolInput<'finish'>) => this.finish(input),
  };

  public constructor(
    private readonly context: RunContext,
    private readonly deps: ToolRunnerDeps,
  ) {
    const urlPattern = /https?:\/\/[^\s<>"'`]+/gu;
    const trailingPunctuation = /[.,;:!?)\]}]+$/u;
    const found = this.context.userText.match(urlPattern) ?? [];
    this.noteSeenUrls(found.map((url) => url.replace(trailingPunctuation, '')));
  }

  public get lastStep(): string | null {
    return this.step;
  }

  public noteSeenUrls(urls: readonly string[]): void {
    for (const url of urls) {
      this.seenUrls.add(url);
      const href = this.parse(url)?.href;
      if (href !== undefined) {
        this.seenUrls.add(href);
      }
    }
  }

  public async run(name: string, input: unknown): Promise<ToolOutcome> {
    if (this.context.signal.aborted) {
      throw new RunCancelledError();
    }
    if (!Object.hasOwn(TOOL_INPUTS, name)) {
      return this.failure('INVALID_INPUT', `unknown tool ${name}`);
    }
    const toolName = name as ToolName;
    const parsed = TOOL_INPUTS[toolName].strict().safeParse(input);
    if (!parsed.success) {
      return this.failure('INVALID_INPUT', parsed.error.issues.map((issue) => issue.path.join('.')).join(', '));
    }
    const problem = this.rangeProblem(toolName, parsed.data);
    if (problem !== null) {
      return this.failure('INVALID_INPUT', problem);
    }
    const whileUnknown: readonly ToolName[] = ['read_page', 'look', 'hand_over', 'ask_user', 'finish'];
    if (this.unknownOutcome && !whileUnknown.includes(toolName)) {
      return this.failure('OUTCOME_UNKNOWN', 'read_page 로 페이지를 읽기 전에는 이 도구를 쓸 수 없어요');
    }
    try {
      return await this.handlers[toolName](parsed.data as never);
    } catch (error) {
      if (error instanceof BrowserRestartedError) {
        return this.afterRestart();
      }
      if (error instanceof SecretOnPageError) {
        return this.failure('SECRET_ON_PAGE');
      }
      if (error instanceof PageReadError) {
        this.unknownOutcome = true;
        return this.failure('OUTCOME_UNKNOWN', error.code);
      }
      throw error;
    }
  }

  private rangeProblem(name: ToolName, data: unknown): string | null {
    const maxScrollSteps = 50;
    const maxOptions = 5;
    const blank = (text: string): boolean => text.trim() === '';
    const badPoint = (...values: number[]): boolean => values.some((value) => !Number.isFinite(value) || value < 0);
    switch (name) {
      case 'read_page': {
        const { part } = data as ToolInput<'read_page'>;
        return Number.isInteger(part) && part >= 1 ? null : 'part must be a whole number from 1';
      }
      case 'scroll': {
        const { x, y, steps } = data as ToolInput<'scroll'>;
        if (badPoint(x, y)) {
          return 'x and y must be zero or more';
        }
        const valid = Number.isInteger(steps) && steps !== 0 && Math.abs(steps) <= maxScrollSteps;
        return valid ? null : `steps must be a whole number from -${maxScrollSteps} to ${maxScrollSteps}, not 0`;
      }
      case 'click':
      case 'type': {
        const { ref, note } = data as ToolInput<'click'>;
        return blank(ref) || blank(note) ? 'ref and note must not be empty' : null;
      }
      case 'open_url':
      case 'drag': {
        const { note } = data as ToolInput<'open_url'>;
        const points =
          name === 'drag' ? Object.values(data as ToolInput<'drag'>).filter((v) => typeof v === 'number') : [];
        if (blank(note) || badPoint(...(points as number[]))) {
          return 'note must not be empty and points must be zero or more';
        }
        return null;
      }
      case 'click_at': {
        const { x, y, note } = data as ToolInput<'click_at'>;
        return blank(note) || badPoint(x, y) ? 'note must not be empty and x, y must be zero or more' : null;
      }
      case 'log_in': {
        const { username_ref, password_ref, submit_ref } = data as ToolInput<'log_in'>;
        const refs = [username_ref, password_ref, submit_ref].filter((ref) => ref !== null);
        return refs.some(blank) ? 'a ref must not be empty' : null;
      }
      case 'ask_user': {
        const { question, options, recommended } = data as ToolInput<'ask_user'>;
        if (blank(question) || options.length > maxOptions || options.some(blank)) {
          return `question must not be empty and options are 0 to ${maxOptions} non-empty texts`;
        }
        const inside =
          recommended === null || (Number.isInteger(recommended) && recommended >= 0 && recommended < options.length);
        return inside ? null : 'recommended must be the number of one of the options';
      }
      case 'finish': {
        const { answer } = data as ToolInput<'finish'>;
        return blank(answer) ? 'answer must not be empty' : null;
      }
      case 'show_screen': {
        const { caption } = data as ToolInput<'show_screen'>;
        return blank(caption) ? 'caption must not be empty' : null;
      }
      default:
        return null;
    }
  }

  private async findSite(input: ToolInput<'find_site'>): Promise<ToolOutcome> {
    const matches = await this.deps.sites.find(
      this.context.userId,
      input.name,
      this.context.userText,
      this.context.texts.words.owner,
    );
    if (matches.length === 0) {
      return this.text('NOT_LISTED');
    }
    const lines = matches.map((site) =>
      [
        site.name,
        site.url,
        `login: ${site.loginUrl ?? '-'}`,
        site.category,
        site.notes,
        site.confirmed ? 'confirmed' : 'listed',
      ].join(' | '),
    );
    return this.text(lines.join('\n'));
  }

  private async confirmSite(input: ToolInput<'confirm_site'>): Promise<ToolOutcome> {
    const host = this.openableHost(input.url);
    if (host === null) {
      return this.failure('URL_NOT_ALLOWED');
    }
    const answer = await this.deps.questions.ask(this.context, {
      kind: 'confirm_site',
      text: this.context.texts.say('question.confirm_site', { name: input.name, host }),
      options: [
        { id: 'yes', label: this.context.texts.say('option.yes') },
        { id: 'no', label: this.context.texts.say('option.no') },
      ],
      allowsText: true,
    });
    if (answer.optionId === 'yes') {
      await this.deps.sites.remember(this.context.userId, { name: input.name, url: input.url });
      return this.text('CONFIRMED');
    }
    if (answer.text === undefined) {
      return this.text('REJECTED');
    }
    const typed = /^https?:\/\//iu.test(answer.text) ? answer.text : `https://${answer.text}`;
    const parsed = this.parse(typed);
    if (parsed === null || this.openableHost(parsed.href) === null) {
      return this.failure('URL_NOT_ALLOWED');
    }
    await this.deps.sites.remember(this.context.userId, { name: input.name, url: parsed.href });
    return this.text(`CONFIRMED_ADDRESS ${parsed.href}`);
  }

  private async openUrl(input: ToolInput<'open_url'>): Promise<ToolOutcome> {
    const host = this.parse(input.url)?.hostname.toLowerCase() ?? '';
    const decision = await this.decide({ tool: 'open_url', effect: input.effect, url: input.url }, null, host);
    if (decision.refused !== undefined) {
      return this.failure(decision.refused);
    }
    if (this.blockedHosts.has(host)) {
      return this.failure('SITE_BLOCKED');
    }
    const known =
      this.seenUrls.has(input.url) || this.seenUrls.has(new URL(input.url).href) || (await this.isApproved(host));
    if (!known && this.context.permissionLevel !== 'allow_all') {
      return this.failure('SITE_NOT_CONFIRMED');
    }
    if (
      decision.ask &&
      !(await this.approve(host, this.say('action.open_url', { url: this.cardText(input.url, 300) })))
    ) {
      return this.failure('USER_REJECTED');
    }
    await this.saveStep(input.note);
    return this.showView(await this.deps.page.open(input.url));
  }

  private async readPage(input: ToolInput<'read_page'>): Promise<ToolOutcome> {
    const view = await this.deps.page.read(input.part);
    this.unknownOutcome = false;
    return this.showView(view);
  }

  private async look(): Promise<ToolOutcome> {
    return this.image(await this.deps.page.look());
  }

  private async scroll(input: ToolInput<'scroll'>): Promise<ToolOutcome> {
    return this.image(await this.deps.page.scroll(input.x, input.y, input.steps));
  }

  private click(input: ToolInput<'click'>): Promise<ToolOutcome> {
    const action: PermissionAction = { tool: 'click', effect: input.effect };
    const describe = (facts: ElementFacts): string => this.say('action.click', { element: this.elementLabel(facts) });
    return this.onElement('click', input.ref, input.note, action, describe, (accept) =>
      this.deps.page.click(input.ref, accept),
    );
  }

  private type(input: ToolInput<'type'>): Promise<ToolOutcome> {
    const action: PermissionAction = { tool: 'type', effect: input.effect, pressEnter: input.press_enter };
    const describe = (facts: ElementFacts): string =>
      this.say(input.press_enter ? 'action.type_enter' : 'action.type', {
        element: this.elementLabel(facts),
        text: this.cardText(input.text, 1_000),
      });
    return this.onElement('type', input.ref, input.note, action, describe, (accept) =>
      this.deps.page.type(input.ref, input.text, input.press_enter, accept),
    );
  }

  private clickAt(input: ToolInput<'click_at'>): Promise<ToolOutcome> {
    const action: PermissionAction = { tool: 'click_at', effect: input.effect };
    const place = { x: String(input.x), y: String(input.y) };
    const described =
      input.text === null
        ? this.say('action.click_at', place)
        : this.say('action.click_at_type', { ...place, text: this.cardText(input.text, 1_000) });
    return this.onPoint(described, input.note, action, () => this.deps.page.clickAt(input.x, input.y, input.text));
  }

  private drag(input: ToolInput<'drag'>): Promise<ToolOutcome> {
    const action: PermissionAction = { tool: 'drag', effect: input.effect };
    return this.onPoint(this.say('action.drag'), input.note, action, () =>
      this.deps.page.drag({ x: input.from_x, y: input.from_y }, { x: input.to_x, y: input.to_y }),
    );
  }

  private async onElement(
    tool: 'click' | 'type',
    ref: string,
    note: string,
    action: PermissionAction,
    describe: (facts: ElementFacts) => string,
    perform: (accept?: PageDialog | 'any') => Promise<ActionResult>,
  ): Promise<ToolOutcome> {
    const maxApprovals = 3;
    const host = await this.currentHost();
    if (this.blockedHosts.has(host)) {
      return this.failure('SITE_BLOCKED');
    }
    let facts = await this.deps.page.inspect(ref);
    if (facts === null) {
      return this.failure('ELEMENT_NOT_FOUND');
    }
    if (tool === 'type' && facts.isGuarded) {
      return this.failure('PASSWORD_FIELD');
    }
    let ask = (await this.decide(action, facts, host)).ask;
    for (let approvals = 0; ask; approvals += 1) {
      if (approvals === maxApprovals) {
        return this.failure('ELEMENT_NOT_FOUND', 'the element kept changing');
      }
      if (!(await this.approve(host, describe(facts)))) {
        return this.failure('USER_REJECTED');
      }
      const again = await this.deps.page.inspect(ref);
      if (again === null) {
        return this.failure('ELEMENT_NOT_FOUND');
      }
      if (tool === 'type' && again.isGuarded) {
        return this.failure('PASSWORD_FIELD');
      }
      ask = !this.sameTarget(facts, again);
      facts = again;
    }
    await this.saveStep(note);
    const acceptAll = this.context.permissionLevel === 'allow_all';
    let result = await perform(acceptAll ? 'any' : undefined);
    if (!acceptAll && result.dialog !== undefined && ['confirm', 'prompt'].includes(result.dialog.type)) {
      if (!(await this.approveDialog(host, result.dialog.message))) {
        return this.failure('USER_REJECTED');
      }
      result = await perform(result.dialog);
    }
    return this.actionOutcome(result);
  }

  private async onPoint(
    described: string,
    note: string,
    action: PermissionAction,
    perform: () => Promise<ActionResult>,
  ): Promise<ToolOutcome> {
    const host = await this.currentHost();
    if (this.blockedHosts.has(host)) {
      return this.failure('SITE_BLOCKED');
    }
    const decision = await this.decide(action, null, host);
    if (decision.ask && !(await this.approve(host, described))) {
      return this.failure('USER_REJECTED');
    }
    await this.saveStep(note);
    return this.actionOutcome(await perform());
  }

  private async logIn(input: ToolInput<'log_in'>): Promise<ToolOutcome> {
    const host = await this.currentHost();
    if (this.blockedHosts.has(host)) {
      return this.failure('SITE_BLOCKED');
    }
    const request = {
      usernameRef: input.username_ref,
      passwordRef: input.password_ref,
      submitRef: input.submit_ref,
      methods: input.methods,
    };
    const keptLogin = await this.deps.login.willUseKeptLogin(this.context, request);
    const decision = await this.decide({ tool: 'log_in', keptLogin }, null, host);
    if (decision.ask && !(await this.approve(host, this.say('action.log_in')))) {
      return this.failure('USER_REJECTED');
    }
    const status = await this.deps.login.logIn(this.context, request);
    return this.withPage(`LOGIN_STATUS ${status}`);
  }

  private async confirmLogin(input: ToolInput<'confirm_login'>): Promise<ToolOutcome> {
    await this.deps.login.confirmLogin(this.context, input.signed_in);
    return this.text('OK');
  }

  private async handOver(input: ToolInput<'hand_over'>): Promise<ToolOutcome> {
    const result = await this.deps.login.handOver(this.context, input.request);
    return this.withPage(result === 'done' ? 'DONE' : 'CANCELLED');
  }

  private async askUser(input: ToolInput<'ask_user'>): Promise<ToolOutcome> {
    const options = input.options.map((label, index) => ({
      id: `option_${index + 1}`,
      label,
      ...(input.recommended === index ? { recommended: true } : {}),
    }));
    if (options.length === 0) {
      options.push({ id: 'text', label: this.say('option.text') });
    }
    const retryHost =
      this.lastBlockedHost !== null && this.blockedHosts.has(this.lastBlockedHost) ? this.lastBlockedHost : null;
    if (retryHost !== null) {
      options.push({ id: 'retry', label: this.context.texts.say('option.retry') });
    }
    const answer = await this.deps.questions.ask(this.context, {
      kind: 'ask_user',
      text: input.question,
      options,
      allowsText: true,
    });
    if (answer.optionId === 'retry' && retryHost !== null) {
      this.blockedHosts.delete(retryHost);
      return this.text('RETRY 사용자가 같은 사이트를 한 번 더 시도해 보라고 했어요');
    }
    if (answer.text !== undefined) {
      return this.text(`USER_TEXT ${answer.text}`);
    }
    const chosen = options.find((option) => option.id === answer.optionId);
    return this.text(`USER_CHOICE ${chosen?.label ?? answer.optionId}`);
  }

  private async showScreen(input: ToolInput<'show_screen'>): Promise<ToolOutcome> {
    const shot = await this.deps.page.look();
    await this.deps.events.image(this.context, shot, input.caption);
    return this.text('SHOWN');
  }

  private finish(input: ToolInput<'finish'>): Promise<ToolOutcome> {
    return Promise.resolve({
      content: [{ type: 'text', text: 'OK' }],
      isError: false,
      finish: { answer: input.answer, result: input.result },
    });
  }

  private async decide(
    action: PermissionAction,
    facts: ElementFacts | null,
    host: string,
  ): Promise<PermissionDecision> {
    return this.deps.policy.decide(this.context.permissionLevel, action, facts, {
      hostApproved: await this.isApproved(host),
      seenUrls: this.seenUrls,
      words: this.context.texts.words,
    });
  }

  private async isApproved(host: string): Promise<boolean> {
    return host !== '' && (await this.deps.sites.isApproved(this.context.userId, host));
  }

  private async approve(host: string, action: string): Promise<boolean> {
    const answer = await this.deps.questions.ask(this.context, {
      kind: 'approve_action',
      text: this.context.texts.say('question.approve_action', { host, action }),
      options: this.approvalOptions(),
    });
    return answer.optionId === 'approve';
  }

  private async approveDialog(host: string, message: string): Promise<boolean> {
    const answer = await this.deps.questions.ask(this.context, {
      kind: 'approve_action',
      text: this.context.texts.say('question.approve_dialog', { host, message: this.cardText(message, 500) }),
      options: this.approvalOptions(),
    });
    return answer.optionId === 'approve';
  }

  private approvalOptions(): { id: string; label: string }[] {
    return [
      { id: 'approve', label: this.context.texts.say('option.approve') },
      { id: 'reject', label: this.context.texts.say('option.reject') },
    ];
  }

  private async saveStep(note: string): Promise<void> {
    await this.deps.events.step(this.context, note);
    this.step = note;
  }

  private elementLabel(facts: ElementFacts): string {
    const maxLength = 40;
    const name = this.cardText(facts.name, maxLength);
    return name === '' ? this.say('element.unnamed') : name;
  }

  private cardText(text: string, maxLength: number): string {
    const invisible = /[\p{Cc}\p{Cf}\p{Co}\p{Cn}\u115F\u1160\u3164\uFFA0]/gu;
    const quotes = /['"`\u2018-\u201F\u2039\u203A\u300C-\u300F]/gu;
    const flat = text
      .replace(/[\p{Z}\s]+/gu, ' ')
      .replace(invisible, '')
      .replace(quotes, '')
      .replace(/\s+/gu, ' ')
      .trim();
    const characters = Array.from(flat);
    return characters.length <= maxLength ? flat : `${characters.slice(0, maxLength).join('').trimEnd()}…`;
  }

  private say(key: SentenceKey, params?: Record<string, string>): string {
    return this.context.texts.say(key, params);
  }

  private sameTarget(before: ElementFacts, after: ElementFacts): boolean {
    return (
      before.name === after.name &&
      before.tag === after.tag &&
      before.role === after.role &&
      before.inputType === after.inputType &&
      before.href === after.href &&
      before.formMethod === after.formMethod &&
      before.formAction === after.formAction &&
      before.pageUrl === after.pageUrl
    );
  }

  private async actionOutcome(result: ActionResult): Promise<ToolOutcome> {
    if (result.outcome === 'unknown') {
      this.unknownOutcome = true;
      return this.failure('OUTCOME_UNKNOWN');
    }
    if (result.outcome === 'not_started') {
      const failed = this.failure('ELEMENT_NOT_FOUND');
      return result.screenshot === undefined
        ? failed
        : { ...failed, content: [...failed.content, { type: 'image', pngBase64: result.screenshot }] };
    }
    if (result.view !== undefined) {
      return this.showView(result.view);
    }
    if (result.screenshot !== undefined) {
      return {
        content: [
          { type: 'text', text: 'NO_VISIBLE_CHANGE 화면이 바뀌지 않았어요. 스크린샷으로 확인해요' },
          { type: 'image', pngBase64: result.screenshot },
        ],
        isError: false,
      };
    }
    return this.text('DONE');
  }

  private async showView(view: PageView): Promise<ToolOutcome> {
    this.noteSeenUrls([view.url, ...view.links]);
    const host = this.parse(view.url)?.hostname.toLowerCase() ?? '';
    switch (view.status) {
      case 'blocked':
        if (host !== '') {
          this.blockedHosts.add(host);
          this.lastBlockedHost = host;
        }
        await this.observe(host, view.symptom ?? 'other');
        return this.failure('SITE_BLOCKED', view.url);
      case 'captcha':
        await this.observe(host, 'captcha');
        return this.failure('CAPTCHA_ON_PAGE', view.url);
      case 'unreachable':
        return this.failure('SITE_UNREACHABLE', view.url);
      case 'secret_on_page':
        return this.failure('SECRET_ON_PAGE', view.url);
      default:
        return this.text(this.pageText(view));
    }
  }

  private pageText(view: PageView): string {
    return `URL: ${view.url}\nTITLE: ${view.title}\nPART: ${view.part}/${view.parts}\n\n${view.text}`;
  }

  private async observe(host: string, symptom: BlockSymptom): Promise<void> {
    try {
      await this.deps.events.observe(this.context, host, symptom);
    } catch (error) {
      if (this.context.signal.aborted) {
        throw new RunCancelledError('The run was cancelled while an observation was recorded', { cause: error });
      }
      this.logger.warn(`could not record a ${symptom} observation: ${String(error)}`);
    }
  }

  private async withPage(head: string): Promise<ToolOutcome> {
    const page = await this.showView(await this.deps.page.read(1));
    return { ...page, content: [{ type: 'text', text: head }, ...page.content] };
  }

  private async afterRestart(): Promise<ToolOutcome> {
    const failed = this.failure('BROWSER_RESTARTED');
    try {
      const page = await this.showView(await this.deps.page.read(1));
      return { ...failed, content: [...failed.content, ...page.content] };
    } catch (error) {
      if (error instanceof BrowserRestartedError) {
        return failed;
      }
      throw error;
    }
  }

  private async currentHost(): Promise<string> {
    return this.parse(await this.deps.page.currentUrl())?.hostname.toLowerCase() ?? '';
  }

  private openableHost(url: string): string | null {
    const decision = this.deps.policy.decide(
      this.context.permissionLevel,
      { tool: 'open_url', effect: 'read', url },
      null,
      { hostApproved: false, seenUrls: this.seenUrls, words: this.context.texts.words },
    );
    return decision.refused === undefined ? (this.parse(url)?.hostname.toLowerCase() ?? null) : null;
  }

  private parse(url: string): URL | null {
    try {
      return new URL(url);
    } catch {
      return null;
    }
  }

  private text(text: string): ToolOutcome {
    return { content: [{ type: 'text', text }], isError: false };
  }

  private image(pngBase64: string): ToolOutcome {
    return { content: [{ type: 'image', pngBase64 }], isError: false };
  }

  private failure(code: ResultCode, detail?: string): ToolOutcome {
    const explanations: Record<ResultCode, string> = {
      USER_REJECTED:
        '사용자가 이 동작을 거절했어요. 같은 동작을 되풀이하지 말고 다른 방법을 찾거나 ask_user 로 물어봐요.',
      URL_NOT_ALLOWED: '이 주소는 열 수 없어요. 인터넷에 공개된 http 나 https 사이트 주소만 열 수 있어요.',
      SITE_NOT_CONFIRMED:
        '사용자가 아직 확인하지 않은 사이트예요. 공식 주소를 찾아 confirm_site 로 확인받은 뒤 열어요.',
      SITE_BLOCKED:
        '이 사이트가 접속을 막았어요. 같은 사이트에는 더 시도하지 말고, 무엇을 시도했는지 알리고 ask_user 로 다음 길을 물어요.',
      SITE_UNREACHABLE:
        '이 사이트에 닿지 않아요. 막은 것과는 다른 일이에요. 사용자에게 알리고 ask_user 로 다음 길을 물어요.',
      CAPTCHA_ON_PAGE:
        '보안 확인이 남아 있어요. 잠시 기다린 뒤 read_page 로 다시 읽어요. 계속 남아 있으면 hand_over 를 불러요.',
      SECRET_ON_PAGE: '페이지에 채워진 비밀번호 칸이 있어서 내용을 읽지 않았어요. 사용자에게 알리고 다른 길을 물어요.',
      PASSWORD_FIELD: '비밀번호 칸에는 쓸 수 없어요. 로그인은 log_in 으로 해요.',
      ELEMENT_NOT_FOUND: '그 요소를 찾지 못했거나 누를 수 없어요. read_page 로 페이지를 다시 읽고 새 ref 를 써요.',
      OUTCOME_UNKNOWN:
        '동작이 일어났는지 알 수 없어요. 같은 동작을 되풀이하지 말고 read_page 로 페이지를 읽어 확인해요.',
      BROWSER_RESTARTED:
        '브라우저가 다시 시작되어 방금 동작은 실행되지 않았을 수 있어요. 아래 페이지를 보고 필요하면 다시 해요.',
      INVALID_INPUT: '입력이 규칙에 맞지 않아요. 고쳐서 다시 불러요.',
    };
    const suffix = detail === undefined ? '' : ` (${detail})`;
    return { content: [{ type: 'text', text: `${code}${suffix} ${explanations[code]}` }], isError: true };
  }
}
