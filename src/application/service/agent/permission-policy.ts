import { Injectable, Logger } from '@nestjs/common';
import type { ElementFacts } from '@/application/port/outbound/browser-page.port.js';
import type { PermissionLevel } from '@/domain/enums/permission-level.js';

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
}

export interface PermissionDecision {
  ask: boolean;
  rule: string;
  refused?: 'URL_NOT_ALLOWED';
}

@Injectable()
export class PermissionPolicy {
  private static readonly KOREAN_CHANGE_WORDS = [
    '삭제',
    '제거',
    '취소',
    '해지',
    '탈퇴',
    '결제',
    '구매',
    '주문',
    '예약',
    '예매',
    '신청',
    '등록',
    '저장',
    '수정',
    '변경',
    '전송',
    '보내기',
    '발송',
    '답장',
    '작성',
    '게시',
    '발행',
    '업로드',
    '제출',
    '승인',
    '거절',
    '수락',
    '동의',
    '담기',
    '찜',
    '좋아요',
    '구독',
    '팔로우',
    '송금',
    '이체',
    '환불',
    '반품',
    '교환',
    '품절',
    '영업중지',
    '로그아웃',
    '차단',
    '신고',
    '적용',
  ];
  private static readonly ENGLISH_CHANGE_WORDS = [
    'delete',
    'remove',
    'cancel',
    'pay',
    'buy',
    'order',
    'checkout',
    'book',
    'submit',
    'save',
    'update',
    'edit',
    'send',
    'reply',
    'post',
    'publish',
    'upload',
    'approve',
    'reject',
    'accept',
    'agree',
    'subscribe',
    'follow',
    'transfer',
    'refund',
    'logout',
    'apply',
    'confirm',
  ];
  private static readonly KOREAN_READ_WORDS = [
    '조회',
    '검색',
    '찾기',
    '더보기',
    '보기',
    '상세',
    '펼치기',
    '접기',
    '열기',
    '닫기',
    '다음',
    '이전',
    '새로고침',
    '필터',
    '정렬',
    '메뉴',
    '달력',
    '기간',
    '오늘',
    '어제',
    '최근',
    '전체',
    '로그인',
  ];
  private static readonly ENGLISH_READ_WORDS = [
    'search',
    'find',
    'view',
    'more',
    'next',
    'prev',
    'open',
    'close',
    'filter',
    'sort',
    'refresh',
    'menu',
    'calendar',
    'login',
  ];
  private static readonly KOREAN_READ_ENDINGS = ['내역', '조회', '목록', '현황', '상세', '보기', '안내', '통계'];
  private static readonly ENGLISH_READ_ENDINGS = ['history', 'list', 'details'];

  private static readonly CHANGE_WORD_PATTERN = new RegExp(
    `${PermissionPolicy.KOREAN_CHANGE_WORDS.join('|')}|(?<![a-z])(?:${PermissionPolicy.ENGLISH_CHANGE_WORDS.join('|')})(?![a-z])`,
  );
  private static readonly READ_WORD_PATTERN = new RegExp(
    `${PermissionPolicy.KOREAN_READ_WORDS.join('|')}|(?<![a-z])(?:${PermissionPolicy.ENGLISH_READ_WORDS.join('|')})(?![a-z])`,
  );
  private static readonly READ_ENDING_PATTERN = new RegExp(
    `(?:${PermissionPolicy.KOREAN_READ_ENDINGS.join('|')}|(?<![a-z])(?:${PermissionPolicy.ENGLISH_READ_ENDINGS.join('|')}))$`,
  );
  private static readonly MARKS_ONLY_PATTERN = /^[\d\s.,:;/\-~()[\]<>«»‹›…|]+$/;
  private static readonly INVISIBLE_PATTERN = /[\u200B-\u200D\u2060\uFEFF]/g;
  private static readonly TRAILING_SYMBOLS_PATTERN = /[\s\p{P}\p{S}]+$/u;
  private static readonly IPV4_PATTERN = /^\d+(?:\.\d+){3}$/;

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
    }
    if (level === 'allow_all') {
      return { ask: false, rule: 'allow_all' };
    }
    if (action.tool === 'read_page' || action.tool === 'look' || action.tool === 'scroll') {
      return { ask: false, rule: 'no_action' };
    }
    if (action.tool === 'log_in' && !action.keptLogin) {
      return { ask: false, rule: 'no_action' };
    }
    if (level === 'ask_every_time') {
      return { ask: true, rule: 'ask_every_time' };
    }
    if (action.tool === 'log_in') {
      return { ask: false, rule: 'login' };
    }
    if (action.effect === 'change') {
      return { ask: true, rule: 'declared_change' };
    }
    if (action.tool === 'open_url') {
      return this.decideOpenUrl(action.url, context);
    }
    if (action.tool === 'click_at' || action.tool === 'drag') {
      return { ask: true, rule: 'unseen_target' };
    }
    return this.decideElement(action, facts, context);
  }

  private decideOpenUrl(url: string, context: PermissionContext): PermissionDecision {
    const parsed = new URL(url);
    if (PermissionPolicy.CHANGE_WORD_PATTERN.test(this.normalize(this.decoded(parsed.pathname + parsed.search)))) {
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
    const clicking = action.tool === 'click';
    const isLink = facts.tag === 'a' || facts.role === 'link';
    if (clicking && (isLink || facts.role === 'tab') && this.endsWithReadWord(name)) {
      return { ask: false, rule: 'read_name' };
    }
    const places = [name, this.pathOf(facts.href, facts.pageUrl), this.pathOf(facts.formAction, facts.pageUrl)];
    if (places.some((place) => PermissionPolicy.CHANGE_WORD_PATTERN.test(place))) {
      return { ask: true, rule: 'change_word' };
    }
    const inForm = facts.formMethod !== null;
    const submits = clicking ? facts.inputType === 'submit' : action.pressEnter && inForm;
    if (submits) {
      return { ask: !(facts.formMethod === 'get' || facts.isSearch), rule: 'form_submit' };
    }
    if (!clicking) {
      if (!action.pressEnter) {
        return { ask: !context.hostApproved, rule: 'typing' };
      }
      return { ask: !facts.isSearch, rule: 'typing' };
    }
    if (facts.role === 'switch') {
      return { ask: true, rule: 'navigation' };
    }
    if (this.isNavigation(facts, isLink)) {
      return { ask: false, rule: 'navigation' };
    }
    const harmless = PermissionPolicy.READ_WORD_PATTERN.test(name) || this.isMarksOnly(name);
    return { ask: !harmless, rule: 'other_button' };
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
    return name !== '' && PermissionPolicy.MARKS_ONLY_PATTERN.test(name);
  }

  private endsWithReadWord(name: string): boolean {
    return PermissionPolicy.READ_ENDING_PATTERN.test(name.replace(PermissionPolicy.TRAILING_SYMBOLS_PATTERN, ''));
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
    return text.normalize('NFKC').replace(PermissionPolicy.INVISIBLE_PATTERN, '').toLowerCase().trim();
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
    return host.includes('.') && !PermissionPolicy.IPV4_PATTERN.test(host);
  }
}
