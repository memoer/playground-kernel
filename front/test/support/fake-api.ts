import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { readFile } from 'node:fs/promises';
import { extname, join } from 'node:path';

export type Option = { id: string; label: string; recommended?: boolean };
export type Question = {
  id: string;
  runId: string;
  kind: string;
  text: string;
  options: Option[];
  allowsText: boolean;
  hasLink: boolean;
  expiresAt: string;
};
export type ApiEvent = { seq: number; type: string; payload: Record<string, unknown>; createdAt: string };
export type RequestBody = { text?: string; optionId?: string; level?: string; clientMessageId?: string };
export type Recorded = {
  method: string;
  path: string;
  query: URLSearchParams;
  body: RequestBody;
  auth: string | undefined;
};

export class FakeApi {
  public readonly key = 'good-key';
  private readonly requests: Recorded[] = [];
  private events: ApiEvent[] = [];
  public activeRunId: string | null = null;
  private openQuestion: Question | null = null;
  private permissionLevel = 'ask_before_changes';
  public answerDelayMs = 0;
  public refuseAnswer: { status: number; code: string } | null = null;
  public linkUrl = '';
  public otherEvents: ApiEvent[] = [];
  public heldEvents = 0;
  public holdNextEvents: Promise<void> | null = null;
  public failConversation = false;
  public heldConversations = 0;
  public holdNextConversation: Promise<void> | null = null;
  public onMessage: (body: RequestBody) => { status: number; body: object } | undefined = () => undefined;
  private server!: Server;
  private frameServer!: Server;

  public get origin(): string {
    return `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }

  private get frameOrigin(): string {
    return `http://127.0.0.1:${(this.frameServer.address() as AddressInfo).port}`;
  }

  public async start(): Promise<void> {
    this.frameServer = createServer((_req, res) => {
      res.setHeader('content-type', 'text/html');
      res.end('<!doctype html><title>kernel</title><input id="kernel-input"><p>kernel page</p>');
    });
    await new Promise<void>((resolve) => this.frameServer.listen(0, '127.0.0.1', resolve));
    this.linkUrl = `${this.frameOrigin}/live`;
    this.server = createServer((req, res) => void this.handle(req, res));
    await new Promise<void>((resolve) => this.server.listen(0, '127.0.0.1', resolve));
  }

  public async stop(): Promise<void> {
    this.server.closeAllConnections();
    this.frameServer.closeAllConnections();
    await Promise.all([
      new Promise((resolve) => this.server.close(resolve)),
      new Promise((resolve) => this.frameServer.close(resolve)),
    ]);
  }

  public reset(): void {
    this.requests.length = 0;
    this.events = [];
    this.activeRunId = null;
    this.openQuestion = null;
    this.permissionLevel = 'ask_before_changes';
    this.answerDelayMs = 0;
    this.refuseAnswer = null;
    this.otherEvents = [];
    this.heldEvents = 0;
    this.holdNextEvents = null;
    this.failConversation = false;
    this.heldConversations = 0;
    this.holdNextConversation = null;
    this.onMessage = () => undefined;
  }

  public push(type: string, payload: Record<string, unknown>): void {
    this.events.push({ seq: this.events.length + 1, type, payload, createdAt: new Date().toISOString() });
  }

  public pushOther(type: string, payload: Record<string, unknown>): void {
    this.otherEvents.push({ seq: this.otherEvents.length + 1, type, payload, createdAt: new Date().toISOString() });
  }

  public ask(question: Question): void {
    this.openQuestion = question;
    this.activeRunId = 'run-1';
    this.push('question_asked', { question });
  }

  public calls(method: string, pathPattern: RegExp): Recorded[] {
    return this.requests.filter((r) => r.method === method && pathPattern.test(r.path));
  }

  private json(res: ServerResponse, status: number, body?: object): void {
    res.statusCode = status;
    res.setHeader('cache-control', 'no-store');
    if (body === undefined) {
      res.end();
      return;
    }
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify(body));
  }

  private async serveStatic(path: string, res: ServerResponse): Promise<void> {
    const distDir = join(process.cwd(), 'dist');
    const contentTypes: Record<string, string> = {
      '.html': 'text/html',
      '.js': 'text/javascript',
      '.css': 'text/css',
      '.svg': 'image/svg+xml',
    };
    const name = path === '/' ? '/index.html' : path;
    try {
      const file = await readFile(join(distDir, name));
      res.setHeader('content-type', contentTypes[extname(name)] ?? 'application/octet-stream');
      res.setHeader(
        'content-security-policy',
        `default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' blob:; connect-src 'self'; frame-src ${this.frameOrigin}; base-uri 'none'; form-action 'self'`,
      );
      res.end(file);
    } catch {
      res.statusCode = 404;
      res.end();
    }
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', 'http://x');
    const path = url.pathname;
    const method = req.method ?? 'GET';
    if (method === 'GET' && !path.startsWith('/me') && !path.startsWith('/conversations')) {
      await this.serveStatic(path, res);
      return;
    }
    const body = await FakeApi.readBody(req);
    const auth = req.headers.authorization;
    this.requests.push({ method, path, query: url.searchParams, body, auth });
    if (auth !== `Bearer ${this.key}`) {
      this.json(res, 401, { code: 'INVALID_ACCESS_KEY', message: 'bad key' });
      return;
    }
    await this.route(method, url, body, res);
  }

  private static async readBody(req: IncomingMessage): Promise<RequestBody> {
    const chunks: Buffer[] = [];
    for await (const chunk of req) {
      chunks.push(chunk as Buffer);
    }
    const raw = Buffer.concat(chunks).toString();
    return raw ? JSON.parse(raw) : {};
  }

  private async route(method: string, url: URL, body: RequestBody, res: ServerResponse): Promise<void> {
    const path = url.pathname;
    if (method === 'GET' && path === '/me') {
      this.json(res, 200, { displayName: '테스터', permissionLevel: this.permissionLevel });
    } else if (method === 'PUT' && path === '/me/permission') {
      this.permissionLevel = body.level ?? this.permissionLevel;
      this.json(res, 200, { permissionLevel: this.permissionLevel });
    } else if (method === 'DELETE' && path === '/me/logins') {
      this.json(res, 204);
    } else if (method === 'POST' && path === '/conversations') {
      this.json(res, 201, { conversationId: 'conv-1' });
    } else if (method === 'GET' && path === '/conversations/conv-1') {
      const hold = this.holdNextConversation;
      if (hold) {
        this.holdNextConversation = null;
        this.heldConversations += 1;
        await hold;
      }
      if (this.failConversation) {
        this.json(res, 500, { code: 'INTERNAL', message: 'down' });
        return;
      }
      this.json(res, 200, {
        conversationId: 'conv-1',
        activeRunId: this.activeRunId,
        openQuestion: this.openQuestion,
        lastSeq: this.events.length,
      });
    } else if (method === 'GET' && path === '/conversations/conv-other') {
      this.json(res, 200, { conversationId: 'conv-other', activeRunId: 'run-2', openQuestion: null, lastSeq: 0 });
    } else if (method === 'GET' && path === '/conversations/conv-other/events') {
      const after = Number(url.searchParams.get('after') ?? 0);
      this.json(res, 200, { events: this.otherEvents.filter((e) => e.seq > after) });
    } else if (method === 'GET' && path === '/conversations/conv-1/events') {
      const hold = this.holdNextEvents;
      if (hold) {
        this.holdNextEvents = null;
        this.heldEvents += 1;
        await hold;
      }
      const after = Number(url.searchParams.get('after') ?? 0);
      this.json(res, 200, { events: this.events.filter((e) => e.seq > after).slice(0, 200) });
    } else if (method === 'POST' && path === '/conversations/conv-1/messages') {
      this.postMessage(res, body);
    } else if (method === 'GET' && path.startsWith('/conversations/conv-1/images/')) {
      const png1x1 = Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==',
        'base64',
      );
      res.setHeader('content-type', 'image/png');
      res.setHeader('cache-control', 'no-store');
      res.end(png1x1);
    } else if (method === 'GET' && /\/questions\/[^/]+\/link$/.test(path)) {
      const expiresAt = new Date(Date.now() + 600_000).toISOString();
      this.json(res, 200, { url: this.linkUrl, expiresAt });
    } else if (method === 'POST' && /\/questions\/[^/]+\/answer$/.test(path)) {
      await new Promise((resolve) => setTimeout(resolve, this.answerDelayMs));
      this.answer(res, body);
    } else if (method === 'POST' && /\/runs\/[^/]+\/cancel$/.test(path)) {
      this.json(res, 202);
    } else {
      this.json(res, 404, { code: 'NOT_FOUND', message: 'nope' });
    }
  }

  private postMessage(res: ServerResponse, body: RequestBody): void {
    const override = this.onMessage(body);
    if (override) {
      this.json(res, override.status, override.body);
      return;
    }
    this.activeRunId = 'run-1';
    this.push('user_message', { text: body.text });
    this.push('run_started', { runId: 'run-1' });
    this.json(res, 202, { runId: 'run-1' });
  }

  private answer(res: ServerResponse, body: RequestBody): void {
    if (this.refuseAnswer) {
      this.json(res, this.refuseAnswer.status, { code: this.refuseAnswer.code, message: 'refused' });
      return;
    }
    const question = this.openQuestion;
    if (question) {
      this.push('question_closed', {
        questionId: question.id,
        status: 'answered',
        optionId: body.optionId,
        ...(body.text !== undefined ? { text: body.text } : {}),
      });
      this.openQuestion = null;
    }
    this.json(res, 200, { status: 'answered' });
  }
}

export const makeQuestion = (kind: string, options: Option[], extra: Partial<Question> = {}): Question => ({
  id: 'q-1',
  runId: 'run-1',
  kind,
  text: `question for ${kind}`,
  options,
  allowsText: false,
  hasLink: false,
  expiresAt: new Date(Date.now() + 600_000).toISOString(),
  ...extra,
});
