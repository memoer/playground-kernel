import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { ClaudeSessions } from '@/adapter/outbound/claude/claude-sessions.js';
import type { ModelSession, ModelSetup } from '@/application/port/outbound/model-session.port.js';
import { RunCancelledError } from '@/application/service/run/run-cancelled-error.js';
import { RunFailedError } from '@/application/service/run/run-failed-error.js';
import type { Settings } from '@/settings.js';

interface Scripted {
  status?: number;
  headers?: Record<string, string>;
  body: unknown;
  delayMs?: number;
}

interface Received {
  headers: IncomingMessage['headers'];
  raw: string;
  json: {
    model: string;
    max_tokens: number;
    thinking: unknown;
    output_config: unknown;
    cache_control: unknown;
    tool_choice: unknown;
    system: string;
    tools: Record<string, unknown>[];
    messages: { role: string; content: unknown }[];
  };
}

class StubClaude {
  private recorded: Received[] = [];
  private readonly script: Scripted[] = [];
  private readonly server: Server;

  public get received(): readonly Received[] {
    return this.recorded;
  }

  public constructor() {
    this.server = createServer((request, response) => {
      const chunks: Buffer[] = [];
      request.on('data', (chunk: Buffer) => chunks.push(chunk));
      request.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf8');
        this.recorded = [...this.recorded, { headers: request.headers, raw, json: JSON.parse(raw) }];
        const next = this.script.shift() ?? {
          status: 500,
          body: { type: 'error', error: { type: 'api_error', message: 'script empty' } },
        };
        setTimeout(() => {
          response.writeHead(next.status ?? 200, { 'content-type': 'application/json', ...next.headers });
          response.end(JSON.stringify(next.body));
        }, next.delayMs ?? 0);
      });
    });
  }

  public async start(): Promise<string> {
    await new Promise<void>((resolve) => this.server.listen(0, '127.0.0.1', resolve));
    return `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }

  public async stop(): Promise<void> {
    this.server.closeAllConnections();
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
  }

  public enqueue(...items: Scripted[]): void {
    this.script.push(...items);
  }

  public reset(): void {
    this.recorded = [];
    this.script.length = 0;
  }
}

class Replies {
  public static message(
    content: unknown[],
    stopReason: string,
    usage: Record<string, number> = { input_tokens: 10, output_tokens: 5 },
  ): Scripted {
    return {
      body: {
        id: 'msg_1',
        type: 'message',
        role: 'assistant',
        model: 'claude-opus-5-5',
        content,
        stop_reason: stopReason,
        stop_sequence: null,
        usage,
      },
    };
  }

  public static error(status: number, headers: Record<string, string> = {}): Scripted {
    return {
      status,
      headers,
      body: { type: 'error', error: { type: 'api_error', message: 'SECRET-DETAIL sk-ant-leak' } },
    };
  }
}

const THINKING = { type: 'thinking', thinking: '', signature: 'sig-abc' };
const TOOL_USE = {
  type: 'tool_use',
  id: 'toolu_1',
  name: 'open_url',
  input: { url: 'https://a.example' },
  caller: { type: 'direct' },
};
const SETUP: ModelSetup = {
  system: 'frozen system',
  tools: [
    {
      name: 'open_url',
      description: 'open a page',
      inputSchema: {
        type: 'object',
        properties: { url: { type: 'string' } },
        required: ['url'],
        additionalProperties: false,
      },
    },
  ],
};
const neverAborted = new AbortController().signal;

describe('ClaudeSessions', () => {
  const stub = new StubClaude();

  beforeAll(async () => {
    process.env.ANTHROPIC_BASE_URL = await stub.start();
  });

  const savedEnv = { ...process.env };

  afterAll(async () => {
    await stub.stop();
    process.env = savedEnv;
  });

  beforeEach(() => {
    stub.reset();
  });

  const settings = (anthropicApiKey: string | undefined): Settings => ({
    appEnv: 'staging',
    databaseUrl: 'x',
    kernelApiKey: 'x',
    kernelProjectId: 'x',
    port: 3000,
    host: '127.0.0.1',
    anthropicApiKey,
    corsOrigins: [],
  });

  const open = (setup: ModelSetup = SETUP): ModelSession => new ClaudeSessions(settings('test-key')).open(setup);
  const start = (text = 'hello', history: { role: 'user' | 'assistant'; text: string }[] = []) =>
    ({ kind: 'start', history, text }) as const;

  it('[when]:the model asks for a tool, [then]:returns the call and sends the fixed request settings', async () => {
    stub.enqueue(Replies.message([THINKING, TOOL_USE], 'tool_use'));

    const reply = await open().next(start(), neverAborted);

    expect(reply.turn).toEqual({
      kind: 'tool_call',
      toolUseId: 'toolu_1',
      name: 'open_url',
      input: { url: 'https://a.example' },
    });
    const request = stub.received[0]!;
    expect(request.headers.authorization).toBe('Bearer test-key');
    expect(request.json).toMatchObject({
      model: 'claude-opus-5-5',
      max_tokens: 16000,
      thinking: { type: 'adaptive' },
      output_config: { effort: 'medium' },
      cache_control: { type: 'ephemeral' },
      tool_choice: { type: 'auto', disable_parallel_tool_use: true },
      system: 'frozen system',
    });
    expect(request.json.tools).toEqual([
      {
        name: 'open_url',
        description: 'open a page',
        strict: true,
        input_schema: SETUP.tools[0]!.inputSchema,
      },
      {
        type: 'web_search_20260318',
        name: 'web_search',
        allowed_callers: ['direct'],
        max_uses: 5,
        user_location: { type: 'approximate', country: 'KR', timezone: 'Asia/Seoul' },
      },
    ]);
  });

  it('[when]:the model answers in text, [then]:returns the text', async () => {
    stub.enqueue(
      Replies.message([THINKING, { type: 'text', text: '안녕' }, { type: 'text', text: '하세요' }], 'end_turn'),
    );

    const reply = await open().next(start(), neverAborted);

    expect(reply.turn).toEqual({ kind: 'answer', text: '안녕하세요' });
  });

  it('[when]:the model refuses, [then]:returns refused', async () => {
    stub.enqueue(Replies.message([], 'refusal'));

    const reply = await open().next(start(), neverAborted);

    expect(reply.turn).toEqual({ kind: 'refused' });
  });

  it('[when]:the reply is cut off by the token limit, [then]:returns cut_off', async () => {
    stub.enqueue(Replies.message([THINKING], 'max_tokens'));

    const reply = await open().next(start(), neverAborted);

    expect(reply.turn).toEqual({ kind: 'cut_off' });
  });

  const enqueuePausedSearch = () => {
    const search = {
      type: 'server_tool_use',
      id: 'srvtoolu_1',
      name: 'web_search',
      input: { query: '맛집' },
      caller: { type: 'direct' },
    };
    const found = {
      type: 'web_search_tool_result',
      tool_use_id: 'srvtoolu_1',
      content: [
        {
          type: 'web_search_result',
          url: 'https://one.example/a',
          title: 'one',
          page_age: null,
          encrypted_content: 'enc-1',
        },
        {
          type: 'web_search_result',
          url: 'https://two.example/b',
          title: 'two',
          page_age: null,
          encrypted_content: 'enc-2',
        },
      ],
      caller: { type: 'direct' },
    };
    stub.enqueue(
      Replies.message([THINKING, search, found], 'pause_turn', { input_tokens: 100, output_tokens: 5 }),
      Replies.message([{ type: 'text', text: '찾았어요' }], 'end_turn', {
        input_tokens: 7,
        cache_read_input_tokens: 200,
        cache_creation_input_tokens: 30,
        output_tokens: 5,
      }),
    );
    return { search, found };
  };

  it('[when]:a search is paused, [then]:continues by itself with the assistant turn and returns the final reply', async () => {
    const { search, found } = enqueuePausedSearch();

    const reply = await open().next(start(), neverAborted);

    expect(reply.turn).toEqual({ kind: 'answer', text: '찾았어요' });
    const second = stub.received[1]!.json.messages;
    expect(second).toHaveLength(2);
    expect(second[1]).toMatchObject({ role: 'assistant', content: [THINKING, search, found] });
  });

  it('[when]:a search is paused, [then]:the urls of every search result are collected', async () => {
    enqueuePausedSearch();

    const reply = await open().next(start(), neverAborted);

    expect(reply.seenUrls).toEqual(['https://one.example/a', 'https://two.example/b']);
  });

  it('[when]:a search is paused, [then]:the input tokens of both requests are summed with the cache tokens', async () => {
    enqueuePausedSearch();

    const reply = await open().next(start(), neverAborted);

    expect(reply.inputTokens).toBe(237);
  });

  it('[when]:a second request follows a tool result, [then]:everything before the new message is byte for byte the same', async () => {
    stub.enqueue(
      Replies.message([THINKING, TOOL_USE], 'tool_use'),
      Replies.message([{ type: 'text', text: 'done' }], 'end_turn'),
    );
    const session = open();

    await session.next(start('hello', [{ role: 'assistant', text: 'earlier' }]), neverAborted);
    await session.next(
      { kind: 'tool_result', toolUseId: 'toolu_1', content: [{ type: 'text', text: 'page' }], isError: false },
      neverAborted,
    );

    const [first, second] = [stub.received[0]!.json, stub.received[1]!.json];
    expect(second.system).toBe(first.system);
    expect(JSON.stringify(second.tools)).toBe(JSON.stringify(first.tools));
    const before = JSON.stringify(first.messages);
    const sharedPrefix = second.messages.slice(0, first.messages.length);
    expect(JSON.stringify(sharedPrefix)).toBe(before);
    expect(second.messages.slice(first.messages.length)).toEqual([
      { role: 'assistant', content: [THINKING, TOOL_USE] },
      {
        role: 'user',
        content: [
          { type: 'tool_result', tool_use_id: 'toolu_1', is_error: false, content: [{ type: 'text', text: 'page' }] },
        ],
      },
    ]);
  });

  it('[when]:the history has two messages of one role in a row, [then]:they are merged so the roles alternate', async () => {
    stub.enqueue(Replies.message([{ type: 'text', text: 'ok' }], 'end_turn'));

    await open().next(
      start('now', [
        { role: 'user', text: 'a' },
        { role: 'user', text: 'b' },
        { role: 'assistant', text: 'c' },
        { role: 'user', text: 'd' },
      ]),
      neverAborted,
    );

    const roles = stub.received[0]!.json.messages.map((message) => message.role);
    expect(roles).toEqual(['user', 'assistant', 'user']);
    expect(JSON.stringify(stub.received[0]!.json.messages[2]!.content)).toContain('now');
    expect(JSON.stringify(stub.received[0]!.json.messages[0]!.content)).toContain('b');
  });

  it('[when]:the history starts with an assistant message, [then]:the request starts with the user', async () => {
    stub.enqueue(Replies.message([{ type: 'text', text: 'ok' }], 'end_turn'));

    await open().next(
      start('now', [
        { role: 'assistant', text: 'cut off from its question' },
        { role: 'user', text: 'a' },
        { role: 'assistant', text: 'b' },
      ]),
      neverAborted,
    );

    const roles = stub.received[0]!.json.messages.map((message) => message.role);
    expect(roles).toEqual(['user', 'assistant', 'user']);
  });

  it('[when]:a tool result carries an image, [then]:it is sent as a base64 png block with the error flag', async () => {
    stub.enqueue(
      Replies.message([TOOL_USE], 'tool_use'),
      Replies.message([{ type: 'text', text: 'seen' }], 'end_turn'),
    );
    const session = open();

    await session.next(start(), neverAborted);
    await session.next(
      { kind: 'tool_result', toolUseId: 'toolu_1', content: [{ type: 'image', pngBase64: 'AAAA' }], isError: true },
      neverAborted,
    );

    const last = stub.received[1]!.json.messages.at(-1)!;
    expect(last.content).toEqual([
      {
        type: 'tool_result',
        tool_use_id: 'toolu_1',
        is_error: true,
        content: [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAAA' } }],
      },
    ]);
  });

  it('[when]:the API answers 429 every time, [then]:retries twice, then fails as model_unavailable without request details in the message', async () => {
    const limited = Replies.error(429, { 'retry-after-ms': '1' });
    stub.enqueue(limited, limited, limited, limited);

    const failure = await open()
      .next(start(), neverAborted)
      .catch((error: unknown) => error);

    expect(stub.received).toHaveLength(3);
    expect(failure).toBeInstanceOf(RunFailedError);
    expect((failure as RunFailedError).code).toBe('model_unavailable');
    expect((failure as RunFailedError).message).not.toContain('SECRET-DETAIL');
    expect((failure as RunFailedError).cause).toBeDefined();
  });

  it('[when]:the API answers 400, [then]:does not retry and fails as model_rejected', async () => {
    stub.enqueue(Replies.error(400), Replies.error(400));

    const failure = await open()
      .next(start(), neverAborted)
      .catch((error: unknown) => error);

    expect(stub.received).toHaveLength(1);
    expect((failure as RunFailedError).code).toBe('model_rejected');
  });

  it('[when]:the API answers 500, [then]:fails as model_unavailable', async () => {
    const broken = Replies.error(500, { 'retry-after-ms': '1' });
    stub.enqueue(broken, broken, broken);

    const failure = await open()
      .next(start(), neverAborted)
      .catch((error: unknown) => error);

    expect((failure as RunFailedError).code).toBe('model_unavailable');
  });

  it('[when]:the signal aborts while a request is in flight, [then]:throws RunCancelledError', async () => {
    stub.enqueue({ ...Replies.message([], 'end_turn'), delayMs: 2_000 });
    const controller = new AbortController();

    const pending = open()
      .next(start(), controller.signal)
      .catch((error: unknown) => error);
    setTimeout(() => controller.abort(), 100);

    expect(await pending).toBeInstanceOf(RunCancelledError);
  });

  it('[when]:no API key is set, [then]:the SDK finds the key from the environment', async () => {
    process.env.ANTHROPIC_API_KEY = 'env-key';
    stub.enqueue(Replies.message([{ type: 'text', text: 'ok' }], 'end_turn'));

    await new ClaudeSessions(settings(undefined)).open(SETUP).next(start(), neverAborted);

    expect(stub.received[0]!.headers.authorization).toBe('Bearer env-key');
  });
});
