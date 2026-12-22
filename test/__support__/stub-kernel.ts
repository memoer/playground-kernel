import {
  createServer,
  type IncomingHttpHeaders,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from 'node:http';
import type { AddressInfo } from 'node:net';

export interface RecordedRequest {
  method: string;
  path: string;
  query: string;
  headers: IncomingHttpHeaders;
  body: unknown;
}

export type StubAnswer = { status: number; body?: unknown; headers?: Record<string, string> } | 'drop' | 'hang';

type Route = { method: string; path: string | RegExp; answers: StubAnswer[]; used: number };

export class StubKernel {
  private recorded: RecordedRequest[] = [];
  private readonly routes: Route[] = [];
  private server: Server | undefined;

  public get requests(): readonly RecordedRequest[] {
    return this.recorded;
  }

  public get baseURL(): string {
    const address = this.server?.address() as AddressInfo;
    return `http://127.0.0.1:${address.port}`;
  }

  public async start(): Promise<void> {
    this.server = createServer((request, response) => {
      const chunks: Buffer[] = [];
      request.on('data', (chunk: Buffer) => chunks.push(chunk));
      request.on('end', () => this.handle(request, response, Buffer.concat(chunks).toString('utf8')));
    });
    await new Promise<void>((resolve) => this.server?.listen(0, '127.0.0.1', resolve));
  }

  public async stop(): Promise<void> {
    this.server?.closeAllConnections();
    await new Promise<void>((resolve) => this.server?.close(() => resolve()));
  }

  public on(method: string, path: string | RegExp, ...answers: StubAnswer[]): void {
    this.routes.push({ method: method.toUpperCase(), path, answers, used: 0 });
  }

  public reset(): void {
    this.recorded = [];
    this.routes.length = 0;
  }

  public called(method: string, path: string | RegExp): RecordedRequest[] {
    return this.recorded.filter(
      (request) => request.method === method.toUpperCase() && StubKernel.matches(path, request.path),
    );
  }

  private handle(request: IncomingMessage, response: ServerResponse, raw: string): void {
    const url = new URL(request.url ?? '/', 'http://stub');
    const recorded: RecordedRequest = {
      method: request.method ?? 'GET',
      path: url.pathname,
      query: url.search,
      headers: request.headers,
      body: raw === '' ? undefined : StubKernel.parse(raw),
    };
    this.recorded = [...this.recorded, recorded];
    const route = this.routeFor(recorded);
    const answer = route ? StubKernel.answerAt(route) : StubKernel.unscripted;
    if (route) {
      route.used += 1;
    }

    if (answer === 'hang') {
      return;
    }
    if (answer === 'drop') {
      request.socket.destroy();
      return;
    }
    const binary = Buffer.isBuffer(answer.body);
    response.writeHead(answer.status, {
      'content-type': binary ? 'image/png' : 'application/json',
      ...answer.headers,
    });
    const payload = binary ? answer.body : answer.body === undefined ? '' : JSON.stringify(answer.body);
    response.end(payload);
  }

  private routeFor(request: RecordedRequest): Route | undefined {
    return this.routes.find(
      (candidate) => candidate.method === request.method && StubKernel.matches(candidate.path, request.path),
    );
  }

  private static readonly unscripted: StubAnswer = { status: 400, body: { message: 'unscripted route' } };

  private static answerAt(route: Route): StubAnswer {
    return route.answers[Math.min(route.used, route.answers.length - 1)] ?? { status: 200, body: {} };
  }

  private static matches(pattern: string | RegExp, path: string): boolean {
    return typeof pattern === 'string' ? pattern === path : pattern.test(path);
  }

  private static parse(raw: string): unknown {
    try {
      return JSON.parse(raw);
    } catch {
      return raw;
    }
  }
}
