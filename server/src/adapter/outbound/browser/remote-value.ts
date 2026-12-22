import type { z } from 'zod';
import { PageReadError } from '@/application/port/outbound/browser-page.port.js';

export class RemoteValue {
  public static parse<T>(schema: z.ZodType<T>, value: unknown): T {
    const parsed = schema.safeParse(value);
    if (!parsed.success) {
      throw new PageReadError('page_error', { cause: parsed.error });
    }
    return parsed.data;
  }
}
