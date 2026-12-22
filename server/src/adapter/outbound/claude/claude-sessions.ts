import Anthropic from '@anthropic-ai/sdk';
import type {
  ModelInput,
  ModelReply,
  ModelSession,
  ModelSessions,
  ModelSetup,
  ToolContent,
} from '@/application/port/outbound/model-session.port.js';
import { RunCancelledError } from '@/application/service/run/run-cancelled-error.js';
import { RunFailedError } from '@/application/service/run/run-failed-error.js';
import type { Settings } from '@/settings.js';

type Message = Anthropic.Messages.MessageParam;
type Request = Omit<Anthropic.Messages.MessageCreateParamsNonStreaming, 'messages'>;

class ClaudeSession implements ModelSession {
  private readonly messages: Message[] = [];

  public constructor(
    private readonly client: Anthropic,
    private readonly request: Request,
  ) {}

  public async next(input: ModelInput, signal: AbortSignal): Promise<ModelReply> {
    const maxPauses = 8;
    const pending = this.messagesFor(input);
    const seenUrls: string[] = [];
    for (let pauses = 0; ; pauses++) {
      const response = await this.send([...this.messages, ...pending], signal);
      pending.push({ role: 'assistant', content: response.content as Anthropic.Messages.ContentBlockParam[] });
      seenUrls.push(...ClaudeSession.urlsOf(response.content));
      if (response.stop_reason === 'pause_turn' && pauses < maxPauses) {
        continue;
      }
      this.messages.push(...pending);
      return { turn: ClaudeSession.turnOf(response), inputTokens: ClaudeSession.inputTokensOf(response), seenUrls };
    }
  }

  private messagesFor(input: ModelInput): Message[] {
    if (input.kind === 'tool_result') {
      return [
        {
          role: 'user',
          content: [
            {
              type: 'tool_result',
              tool_use_id: input.toolUseId,
              is_error: input.isError,
              content: input.content.map((part) => ClaudeSession.partOf(part)),
            },
          ],
        },
      ];
    }
    const merged: Message[] = [];
    for (const item of [...input.history, { role: 'user' as const, text: input.text }]) {
      const answersNothing = merged.length === 0 && item.role === 'assistant';
      if (item.text.trim() === '' || answersNothing) {
        continue;
      }
      const block = { type: 'text' as const, text: item.text };
      const last = merged.at(-1);
      if (last?.role === item.role) {
        (last.content as Anthropic.Messages.TextBlockParam[]).push(block);
      } else {
        merged.push({ role: item.role, content: [block] });
      }
    }
    return merged;
  }

  private async send(messages: Message[], signal: AbortSignal): Promise<Anthropic.Messages.Message> {
    try {
      return await this.client.messages.create({ ...this.request, messages }, { signal });
    } catch (error) {
      throw ClaudeSession.translate(error, signal);
    }
  }

  private static partOf(part: ToolContent): Anthropic.Messages.TextBlockParam | Anthropic.Messages.ImageBlockParam {
    if (part.type === 'text') {
      return { type: 'text', text: part.text };
    }
    return { type: 'image', source: { type: 'base64', media_type: 'image/png', data: part.pngBase64 } };
  }

  private static urlsOf(content: Anthropic.Messages.ContentBlock[]): string[] {
    return content.flatMap((block) =>
      block.type === 'web_search_tool_result' && Array.isArray(block.content)
        ? block.content.map((result) => result.url)
        : [],
    );
  }

  private static inputTokensOf(response: Anthropic.Messages.Message): number {
    const usage = response.usage;
    return usage.input_tokens + (usage.cache_read_input_tokens ?? 0) + (usage.cache_creation_input_tokens ?? 0);
  }

  private static turnOf(response: Anthropic.Messages.Message): ModelReply['turn'] {
    if (response.stop_reason === 'refusal') {
      return { kind: 'refused' };
    }
    const call = response.content.find((block) => block.type === 'tool_use');
    if (call && response.stop_reason === 'tool_use') {
      return { kind: 'tool_call', toolUseId: call.id, name: call.name, input: call.input };
    } else if (response.stop_reason === 'end_turn' || response.stop_reason === 'stop_sequence') {
      const text = response.content.map((block) => (block.type === 'text' ? block.text : '')).join('');
      return { kind: 'answer', text };
    } else {
      return { kind: 'cut_off' };
    }
  }

  private static translate(error: unknown, signal: AbortSignal): unknown {
    if (signal.aborted || error instanceof Anthropic.APIUserAbortError) {
      return new RunCancelledError('cancelled', { cause: error });
    } else if (error instanceof Anthropic.APIConnectionError) {
      return new RunFailedError('model_unavailable', { cause: error });
    } else if (error instanceof Anthropic.APIError && typeof error.status === 'number') {
      const unavailable = error.status === 429 || error.status >= 500;
      return new RunFailedError(unavailable ? 'model_unavailable' : 'model_rejected', { cause: error });
    } else {
      return error;
    }
  }
}

export class ClaudeSessions implements ModelSessions {
  private readonly client: Anthropic;

  public constructor(settings: Settings) {
    const timeoutMs = 180_000;
    const maxRetries = 2;
    this.client = new Anthropic({
      apiKey: settings.anthropicApiKey,
      timeout: timeoutMs,
      maxRetries,
    });
  }

  public open(setup: ModelSetup): ModelSession {
    const model = 'claude-opus-5-5';
    const tools: Anthropic.Messages.ToolUnion[] = [
      ...setup.tools.map((tool) => ({
        name: tool.name,
        description: tool.description,
        input_schema: tool.inputSchema as Anthropic.Messages.Tool.InputSchema,
        strict: true,
      })),
      {
        type: 'web_search_20260318',
        name: 'web_search',
        allowed_callers: ['direct'],
        max_uses: 5,
        user_location: { type: 'approximate', country: 'KR', timezone: 'Asia/Seoul' },
      },
    ];
    return new ClaudeSession(this.client, {
      model,
      max_tokens: 16_000,
      thinking: { type: 'adaptive' },
      output_config: { effort: 'medium' },
      cache_control: { type: 'ephemeral' },
      tool_choice: { type: 'auto', disable_parallel_tool_use: true },
      system: setup.system,
      tools,
    });
  }
}
