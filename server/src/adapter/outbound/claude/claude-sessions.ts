import Anthropic from '@anthropic-ai/sdk';
import type { ModelSession, ModelSessions, ModelSetup } from '@/application/port/outbound/model-session.port.js';
import type { Settings } from '@/settings.js';
import { ClaudeSession } from './claude-session.js';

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
