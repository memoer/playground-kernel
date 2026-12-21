import { Inject, Injectable } from '@nestjs/common';
import {
  AGENT_TEXT_PORT,
  type AgentTextData,
  type AgentTextPort,
  type AgentWordKind,
} from '@/application/port/outbound/agent-text.port.js';
import type { ToolDefinition } from '@/application/port/outbound/model-session.port.js';
import type { PermissionLevel } from '@/domain/enums/permission-level.js';
import type { FailureCode } from '@/domain/enums/run-outcome.js';
import { TOOL_INPUTS, buildTools, type ToolName } from './tools.js';

const PLACEHOLDERS = {
  'failure.kernel_unavailable': [],
  'failure.browser_limit': [],
  'failure.model_unavailable': [],
  'failure.model_rejected': [],
  'failure.model_refused': [],
  'failure.turn_limit': [],
  'failure.time_limit': [],
  'failure.context_limit': [],
  'failure.question_expired': [],
  'failure.server_restarted': [],
  'failure.internal_error': [],
  'failure.cancelled': [],
  'failure.last_step': ['step'],
  'question.approve_action': ['host', 'action'],
  'action.click': ['element'],
  'action.type': ['element', 'text'],
  'action.type_enter': ['element', 'text'],
  'action.click_at': ['x', 'y'],
  'action.click_at_type': ['x', 'y', 'text'],
  'action.drag': [],
  'action.open_url': ['url'],
  'action.log_in': [],
  'element.unnamed': [],
  'question.approve_dialog': ['host', 'message'],
  'question.confirm_site': ['name', 'host'],
  'question.confirm_login_host': ['site', 'host'],
  'question.login_method': ['site'],
  'question.fill_login': ['site'],
  'question.save_login': ['site'],
  'question.live_view_login': ['method'],
  'question.live_view_request': ['request'],
  'notice.login_remembered': [],
  'notice.vault_full': [],
  'reminder.finish_now': [],
  'option.approve': [],
  'option.reject': [],
  'option.yes': [],
  'option.no': [],
  'option.password': [],
  'option.forgot': [],
  'option.cancel': [],
  'option.submitted': [],
  'option.another_way': [],
  'option.keep': [],
  'option.discard': [],
  'option.done': [],
  'option.retry': [],
  'option.text': [],
} as const satisfies Record<`failure.${FailureCode | 'cancelled' | 'last_step'}`, readonly string[]> &
  Record<string, readonly string[]>;

export type SentenceKey = keyof typeof PLACEHOLDERS;

export interface AgentWords {
  readonly change: readonly string[];
  readonly read: readonly string[];
  readonly readEnding: readonly string[];
  readonly owner: readonly string[];
}

export class AgentTextsError extends Error {}

export class AgentTexts {
  public readonly system: string;
  public readonly words: AgentWords;
  private readonly toolList: ToolDefinition[];

  public constructor(
    private readonly contents: ReadonlyMap<string, string>,
    words: AgentWords,
  ) {
    this.system = this.contentOf('prompt.system');
    this.words = Object.freeze({
      change: Object.freeze([...words.change]),
      read: Object.freeze([...words.read]),
      readEnding: Object.freeze([...words.readEnding]),
      owner: Object.freeze([...words.owner]),
    });
    this.toolList = buildTools((name) => this.contentOf(`tool.${name}`));
  }

  public level(level: PermissionLevel): string {
    return this.contentOf(`prompt.level.${level}`);
  }

  public tools(): ToolDefinition[] {
    return [...this.toolList];
  }

  public say(key: SentenceKey, params: Record<string, string> = {}): string {
    const declared: readonly string[] = PLACEHOLDERS[key];
    return this.contentOf(key).replace(/\{(\w+)\}/g, (match: string, name: string) => {
      if (!declared.includes(name)) {
        return match;
      }
      const value = params[name];
      if (value === undefined) {
        throw new AgentTextsError(`agent text ${key}: no value for {${name}}`);
      }
      return value;
    });
  }

  private contentOf(key: string): string {
    const content = this.contents.get(key);
    if (content === undefined) {
      throw new AgentTextsError(`agent text ${key} is missing`);
    }
    return content;
  }
}

@Injectable()
export class AgentTextBook {
  public constructor(@Inject(AGENT_TEXT_PORT) private readonly port: AgentTextPort) {}

  public async load(): Promise<AgentTexts> {
    const data = await this.port.findAll();
    const contents = new Map(data.texts.map((row) => [row.key, row.content]));
    const words = this.groupWords(data);
    const problems = [...this.textProblems(contents), ...this.wordProblems(words)];
    if (problems.length > 0) {
      throw new AgentTextsError(`agent texts are not usable: ${problems.join('; ')}`);
    }
    return new AgentTexts(contents, {
      change: words.change,
      read: words.read,
      readEnding: words.read_ending,
      owner: words.owner,
    });
  }

  private groupWords(data: AgentTextData): Record<AgentWordKind, string[]> {
    const words: Record<AgentWordKind, string[]> = { change: [], read: [], read_ending: [], owner: [] };
    for (const row of data.words) {
      words[row.kind].push(row.word);
    }
    return words;
  }

  private textProblems(contents: ReadonlyMap<string, string>): string[] {
    const levels: PermissionLevel[] = ['ask_every_time', 'ask_before_changes', 'allow_all'];
    const plain = [
      'prompt.system',
      ...levels.map((level) => `prompt.level.${level}`),
      ...(Object.keys(TOOL_INPUTS) as ToolName[]).map((name) => `tool.${name}`),
    ];
    const problems = plain.filter((key) => !contents.has(key)).map((key) => `text ${key} is missing`);
    for (const [key, names] of Object.entries(PLACEHOLDERS)) {
      const content = contents.get(key);
      if (content === undefined) {
        problems.push(`text ${key} is missing`);
        continue;
      }
      for (const name of names) {
        if (!content.includes(`{${name}}`)) {
          problems.push(`text ${key} lost its placeholder {${name}}`);
        }
      }
    }
    return problems;
  }

  private wordProblems(words: Record<AgentWordKind, string[]>): string[] {
    const mustFill: AgentWordKind[] = ['change', 'read', 'owner'];
    return mustFill.filter((kind) => words[kind].length === 0).map((kind) => `word list ${kind} is empty`);
  }
}
