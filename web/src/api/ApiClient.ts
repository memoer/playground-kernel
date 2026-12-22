import type { z } from 'zod';
import { errorBodySchema, meSchema } from './schemas.ts';

export class Unauthorized extends Error {}

type Me = z.infer<typeof meSchema>;

export type LoginOutcome = { kind: 'ok'; api: ApiClient; me: Me } | { kind: 'rejected' } | { kind: 'unreachable' };

export type ApiResult = { status: number; ok: boolean; data: unknown; response: Response };

export class ApiClient {
  private static readonly TIMEOUT_MS = 15000;

  public constructor(
    private readonly key: string,
    private readonly onUnauthorized: (message: string) => void,
    private readonly baseUrl: string = import.meta.env.VITE_API_BASE_URL ?? '',
  ) {}

  public async request(method: string, path: string, body?: unknown, signal?: AbortSignal): Promise<ApiResult> {
    const headers: Record<string, string> = { Authorization: `Bearer ${this.key}` };
    if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
    }

    const signals = [AbortSignal.timeout(ApiClient.TIMEOUT_MS)];
    if (signal) {
      signals.push(signal);
    }

    const response = await fetch(`${this.baseUrl}${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      cache: 'no-store',
      signal: AbortSignal.any(signals),
    });

    const isJson = (response.headers.get('content-type') ?? '').includes('application/json');
    const data: unknown = isJson ? await response.json().catch(() => null) : null;
    return { status: response.status, ok: response.ok, data, response };
  }

  public async call(method: string, path: string, body?: unknown, signal?: AbortSignal): Promise<ApiResult> {
    const result = await this.request(method, path, body, signal);
    if (result.status === 401) {
      this.onUnauthorized('접근 키가 올바르지 않아요');
      throw new Unauthorized();
    }
    return result;
  }

  public static async login(key: string, onUnauthorized: (message: string) => void): Promise<LoginOutcome> {
    const api = new ApiClient(key, onUnauthorized);
    try {
      const result = await api.request('GET', '/me');
      if (result.status === 401) {
        return { kind: 'rejected' };
      }
      const me = ApiClient.parse(result, meSchema);
      return result.ok && me ? { kind: 'ok', api, me } : { kind: 'unreachable' };
    } catch {
      return { kind: 'unreachable' };
    }
  }

  public static parse<T extends z.ZodType>(result: ApiResult, schema: T): z.infer<T> | null {
    const parsed = schema.safeParse(result.data);
    return parsed.success ? parsed.data : null;
  }

  public static errorText(result: ApiResult, fallback: string): string {
    const message = ApiClient.parse(result, errorBodySchema)?.message;
    return message ? message : fallback;
  }

  public static errorCode(result: ApiResult): string | undefined {
    return ApiClient.parse(result, errorBodySchema)?.code;
  }
}
