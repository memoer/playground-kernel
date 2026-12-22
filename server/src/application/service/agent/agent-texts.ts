import { z } from 'zod';
import type { ToolDefinition } from '@/application/port/outbound/model-session.port.js';
import type { PermissionLevel } from '@/domain/enums/permission-level.js';
import type { FailureCode } from '@/domain/enums/run-outcome.js';
import type { RunContext } from '@/application/service/run/run-context.js';
import { AgentTextsError } from './agent-texts-error.js';
import { TOOL_INPUTS, type ToolName } from './tools.js';

export interface AgentWords {
  readonly change: readonly string[];
  readonly readEnding: readonly string[];
  readonly owner: readonly string[];
}

export type SentenceKey = keyof typeof AgentTexts.PLACEHOLDERS;

export class AgentTexts {
  public static readonly PLACEHOLDERS = {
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
    'action.open_url': ['url'],
    'action.log_in': [],
    'element.unnamed': [],
    'action.press_at': ['element'],
    'action.press_at_type': ['element', 'text'],
    'action.drag_element': ['element'],
    'element.described': ['target'],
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
      readEnding: Object.freeze([...words.readEnding]),
      owner: Object.freeze([...words.owner]),
    });
    this.toolList = this.buildTools();
  }

  public level(level: PermissionLevel): string {
    return this.contentOf(`prompt.level.${level}`);
  }

  public tools(): ToolDefinition[] {
    return [...this.toolList];
  }

  public firstMessage(run: RunContext): string {
    const marker = /<\/?user_request>/gi;
    return [
      `오늘: ${run.today}`,
      `허락 수준: ${this.level(run.permissionLevel)}`,
      '',
      '<user_request>',
      run.userText.replace(marker, ''),
      '</user_request>',
    ].join('\n');
  }

  public say(key: SentenceKey, params: Record<string, string> = {}): string {
    const declared: readonly string[] = AgentTexts.PLACEHOLDERS[key];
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

  private buildTools(): ToolDefinition[] {
    const withAnyOf = (node: unknown): unknown => {
      if (Array.isArray(node)) {
        return node.map(withAnyOf);
      } else if (node && typeof node === 'object') {
        const { type, ...rest } = node as Record<string, unknown>;
        const converted = Object.fromEntries(Object.entries(rest).map(([key, child]) => [key, withAnyOf(child)]));
        if (Array.isArray(type)) {
          return { ...converted, anyOf: type.map((single) => ({ type: single })) };
        } else {
          return type === undefined ? converted : { type, ...converted };
        }
      } else {
        return node;
      }
    };

    return (Object.keys(TOOL_INPUTS) as ToolName[]).map((name) => {
      const { $schema: _schema, ...schema } = z.toJSONSchema(TOOL_INPUTS[name]);
      return {
        name,
        description: this.contentOf(`tool.${name}`),
        inputSchema: withAnyOf(schema) as Record<string, unknown>,
      };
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
