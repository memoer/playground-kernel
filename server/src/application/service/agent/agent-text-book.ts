import { Inject, Injectable } from '@nestjs/common';
import {
  AGENT_TEXT_PORT,
  type AgentTextData,
  type AgentTextPort,
  type AgentWordKind,
} from '@/application/port/outbound/agent-text.port.js';
import type { PermissionLevel } from '@/domain/enums/permission-level.js';
import { AgentTextsError } from './agent-texts-error.js';
import { AgentTexts, type AgentWords } from './agent-texts.js';
import { TOOL_INPUTS, type ToolName } from './tools.js';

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
    return new AgentTexts(contents, words);
  }

  private groupWords(data: AgentTextData): AgentWords {
    const wordsOf = (kind: AgentWordKind): string[] =>
      data.words.filter((row) => row.kind === kind).map((row) => row.word);
    return {
      change: wordsOf('change'),
      readEnding: wordsOf('read_ending'),
      owner: wordsOf('owner'),
    };
  }

  private textProblems(contents: ReadonlyMap<string, string>): string[] {
    const levels: PermissionLevel[] = ['ask_every_time', 'ask_before_changes', 'allow_all'];
    const plain = [
      'prompt.system',
      ...levels.map((level) => `prompt.level.${level}`),
      ...(Object.keys(TOOL_INPUTS) as ToolName[]).map((name) => `tool.${name}`),
    ];
    const missing = plain.filter((key) => !contents.has(key)).map((key) => `text ${key} is missing`);
    const placeholderProblems = Object.entries(AgentTexts.PLACEHOLDERS).flatMap(([key, names]) => {
      const content = contents.get(key);
      return content === undefined
        ? [`text ${key} is missing`]
        : names
            .filter((name) => !content.includes(`{${name}}`))
            .map((name) => `text ${key} lost its placeholder {${name}}`);
    });
    return [...missing, ...placeholderProblems];
  }

  private wordProblems(words: AgentWords): string[] {
    const mustFill = ['change', 'owner'] as const;
    return mustFill.filter((kind) => words[kind].length === 0).map((kind) => `word list ${kind} is empty`);
  }
}
