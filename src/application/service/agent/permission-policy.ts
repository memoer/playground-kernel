import { Injectable, Logger } from '@nestjs/common';
import type { ElementFacts } from '@/application/port/outbound/browser-page.port.js';
import type { PermissionLevel } from '@/domain/enums/permission-level.js';
import type { AgentWords } from './agent-texts.js';

export type PermissionAction =
  | { tool: 'open_url'; effect: 'read' | 'change'; url: string }
  | { tool: 'click'; effect: 'read' | 'change' }
  | { tool: 'type'; effect: 'read' | 'change'; pressEnter: boolean }
  | { tool: 'click_at'; effect: 'read' | 'change' }
  | { tool: 'drag'; effect: 'read' | 'change' }
  | { tool: 'log_in'; keptLogin: boolean }
  | { tool: 'read_page' }
  | { tool: 'look' }
  | { tool: 'scroll' };

export interface PermissionContext {
  hostApproved: boolean;
  seenUrls: ReadonlySet<string>;
  words: AgentWords;
}

export interface PermissionDecision {
  ask: boolean;
  rule: string;
  refused?: 'URL_NOT_ALLOWED';
}

interface WordPatterns {
  change: RegExp;
  read: RegExp;
  readEnding: RegExp;
}

@Injectable()
export class PermissionPolicy {
  private readonly patternsByWords = new WeakMap<object, WordPatterns>();
  private readonly logger = new Logger(PermissionPolicy.name);

  public decide(
    level: PermissionLevel,
    action: PermissionAction,
    facts: ElementFacts | null,
    context: PermissionContext,
  ): PermissionDecision {
    const decision = this.resolve(level, action, facts, context);
    this.logger.log(`permission tool=${action.tool} level=${level} rule=${decision.rule} ask=${decision.ask}`);
    return decision;
  }

  private resolve(
    level: PermissionLevel,
    action: PermissionAction,
    facts: ElementFacts | null,
    context: PermissionContext,
  ): PermissionDecision {
    if (action.tool === 'open_url' && !this.isAllowedUrl(action.url)) {
      return { ask: false, rule: 'url_not_allowed', refused: 'URL_NOT_ALLOWED' };
    } else if (level === 'allow_all') {
      return { ask: false, rule: 'allow_all' };
    } else if (action.tool === 'read_page' || action.tool === 'look' || action.tool === 'scroll') {
      return { ask: false, rule: 'no_action' };
    } else if (action.tool === 'log_in' && !action.keptLogin) {
      return { ask: false, rule: 'no_action' };
    } else if (level === 'ask_every_time') {
      return { ask: true, rule: 'ask_every_time' };
    } else if (action.tool === 'log_in') {
      return { ask: false, rule: 'login' };
    } else if (action.effect === 'change') {
      return { ask: true, rule: 'declared_change' };
    } else if (action.tool === 'open_url') {
      return this.decideOpenUrl(action.url, context);
    } else if (action.tool === 'click_at' || action.tool === 'drag') {
      return { ask: true, rule: 'unseen_target' };
    } else {
      return this.decideElement(action, facts, context);
    }
  }

  private decideOpenUrl(url: string, context: PermissionContext): PermissionDecision {
    const parsed = new URL(url);
    const { change } = this.patternsOf(context.words);
    const path = this.normalize(this.decoded(parsed.pathname + parsed.search));
    if (change.test(path)) {
      return { ask: true, rule: 'change_word' };
    }

    const known = context.hostApproved || context.seenUrls.has(url) || context.seenUrls.has(parsed.href);
    return { ask: !known, rule: 'open_url' };
  }

  private decideElement(
    action: { tool: 'click' } | { tool: 'type'; pressEnter: boolean },
    facts: ElementFacts | null,
    context: PermissionContext,
  ): PermissionDecision {
    if (!facts) {
      return { ask: true, rule: 'other_button' };
    }

    const name = this.normalize(facts.name);
    const patterns = this.patternsOf(context.words);
    const clicking = action.tool === 'click';
    const isLink = facts.tag === 'a' || facts.role === 'link';
    if (clicking && (isLink || facts.role === 'tab') && this.endsWithReadWord(name, patterns)) {
      return { ask: false, rule: 'read_name' };
    }

    const places = [name, this.pathOf(facts.href, facts.pageUrl), this.pathOf(facts.formAction, facts.pageUrl)];
    if (places.some((place) => patterns.change.test(place))) {
      return { ask: true, rule: 'change_word' };
    }

    const inForm = facts.formMethod !== null;
    const submits = clicking ? facts.inputType === 'submit' : action.pressEnter && inForm;
    if (submits) {
      return { ask: !(facts.formMethod === 'get' || facts.isSearch), rule: 'form_submit' };
    } else if (!clicking) {
      return action.pressEnter
        ? { ask: !facts.isSearch, rule: 'typing' }
        : { ask: !context.hostApproved, rule: 'typing' };
    } else if (facts.role === 'switch') {
      return { ask: true, rule: 'navigation' };
    } else if (this.isNavigation(facts, isLink)) {
      return { ask: false, rule: 'navigation' };
    } else {
      const harmless = patterns.read.test(name) || this.isMarksOnly(name);
      return { ask: !harmless, rule: 'other_button' };
    }
  }

  private isNavigation(facts: ElementFacts, isLink: boolean): boolean {
    if (isLink && facts.href !== null && /^https?:/i.test(facts.href.trim())) {
      return true;
    }
    return (
      ['tab', 'radio', 'checkbox', 'combobox', 'listbox'].includes(facts.role ?? '') ||
      ['select', 'summary'].includes(facts.tag) ||
      ['radio', 'checkbox'].includes(facts.inputType ?? '')
    );
  }

  private isMarksOnly(name: string): boolean {
    const marksOnlyPattern = /^[\d\s.,:;/\-~()[\]<>«»‹›…|]+$/;
    return name !== '' && marksOnlyPattern.test(name);
  }

  private endsWithReadWord(name: string, patterns: WordPatterns): boolean {
    const trailingSymbolsPattern = /[\s\p{P}\p{S}]+$/u;
    return patterns.readEnding.test(name.replace(trailingSymbolsPattern, ''));
  }

  private pathOf(address: string | null, base: string): string {
    if (!address) {
      return '';
    }
    try {
      const parsed = new URL(address, base);
      return this.normalize(this.decoded(parsed.pathname + parsed.search));
    } catch {
      return this.normalize(address);
    }
  }

  private decoded(text: string): string {
    try {
      return decodeURIComponent(text);
    } catch {
      return text;
    }
  }

  private normalize(text: string): string {
    const invisiblePattern = /[\u200B-\u200D\u2060\uFEFF]/g;
    return text.normalize('NFKC').replace(invisiblePattern, '').toLowerCase().trim();
  }

  private isAllowedUrl(url: string): boolean {
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      return false;
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return false;
    }
    const host = parsed.hostname.toLowerCase().replace(/\.$/, '');
    if (host === 'localhost' || host.endsWith('.localhost') || host.startsWith('[')) {
      return false;
    }
    const ipv4Pattern = /^\d+(?:\.\d+){3}$/;
    return host.includes('.') && !ipv4Pattern.test(host);
  }

  private patternsOf(words: AgentWords): WordPatterns {
    const cached = this.patternsByWords.get(words);
    if (cached) {
      return cached;
    }
    const patterns = {
      change: new RegExp(this.alternatives(words.change, '')),
      read: new RegExp(this.alternatives(words.read, '')),
      readEnding: new RegExp(this.alternatives(words.readEnding, '$')),
    };
    this.patternsByWords.set(words, patterns);
    return patterns;
  }

  private alternatives(words: readonly string[], tail: string): string {
    const escape = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const hangul = /[\u1100-\u11FF\u3130-\u318F\uAC00-\uD7AF]/u;
    const normalized = words.map((word) => this.normalize(word)).filter((word) => word !== '');
    const korean = normalized.filter((word) => hangul.test(word)).map(escape);
    const english = normalized.filter((word) => !hangul.test(word)).map(escape);
    const parts = [
      korean.length > 0 ? korean.join('|') : '',
      english.length > 0 ? `(?<![a-z])(?:${english.join('|')})${tail === '' ? '(?![a-z])' : ''}` : '',
    ].filter((part) => part !== '');
    if (parts.length === 0) {
      return '(?!)';
    }
    return tail === '' ? parts.join('|') : `(?:${parts.join('|')})${tail}`;
  }
}
