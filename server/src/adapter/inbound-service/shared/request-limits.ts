import { ThrottlerModule } from '@nestjs/throttler';
import type { DynamicModule } from '@nestjs/common';

export class RequestLimits {
  public static readonly WINDOW_MS = 60_000;
  public static readonly GENERAL = 600;
  public static readonly SEND_MESSAGE = 6;

  public static module(): DynamicModule {
    return ThrottlerModule.forRoot({
      throttlers: [{ name: 'default', ttl: RequestLimits.WINDOW_MS, limit: RequestLimits.GENERAL }],
    });
  }
}
