import { Inject, Injectable, Logger } from '@nestjs/common';
import type { CanActivate, ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { USER_PORT, type UserPort } from '@/application/port/outbound/user.port.js';
import { AccessKey } from '@/lib/access-key.js';
import { ApiException } from './api-exception.js';
import type { AuthenticatedRequest } from './current-user.decorator.js';
import { IS_PUBLIC } from './public.decorator.js';

@Injectable()
export class AccessKeyGuard implements CanActivate {
  private static readonly MAX_FAILURES = 10;

  private readonly logger = new Logger(AccessKeyGuard.name);
  private readonly failures = new Map<string, number[]>();

  public constructor(
    @Inject(USER_PORT) private readonly users: UserPort,
    private readonly reflector: Reflector,
  ) {}

  public async canActivate(context: ExecutionContext): Promise<boolean> {
    if (this.reflector.getAllAndOverride<boolean | undefined>(IS_PUBLIC, [context.getHandler(), context.getClass()])) {
      return true;
    }
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const key = AccessKey.fromAuthorizationHeader(request.headers.authorization);
    const user = key === null ? null : await this.users.findActiveByAccessKeyHash(AccessKey.hash(key));
    if (user === null) {
      this.refuseFailedKey(request.socket.remoteAddress ?? 'unknown');
    }
    request.currentUser = user;
    return true;
  }

  private refuseFailedKey(address: string): never {
    if (this.recentFailures(address).length >= AccessKeyGuard.MAX_FAILURES) {
      throw new ApiException(
        429,
        'TOO_MANY_FAILED_ATTEMPTS',
        '접근 키를 너무 여러 번 틀렸습니다. 잠시 뒤에 다시 시도해 주세요.',
      );
    }
    this.recordFailure(address);
    throw new ApiException(401, 'INVALID_ACCESS_KEY', '접근 키가 올바르지 않습니다.');
  }

  private recentFailures(address: string): number[] {
    const windowMs = 60_000;
    const since = Date.now() - windowMs;
    return (this.failures.get(address) ?? []).filter((at) => at > since);
  }

  private pruneFailures(address: string): void {
    const recent = this.recentFailures(address);
    if (recent.length === 0) {
      this.failures.delete(address);
    } else {
      this.failures.set(address, recent);
    }
  }

  private recordFailure(address: string): void {
    const sweepAbove = 1_000;
    if (this.failures.size > sweepAbove) {
      for (const known of this.failures.keys()) {
        this.pruneFailures(known);
      }
    }
    const counted = [...this.recentFailures(address), Date.now()];
    this.failures.set(address, counted);
    if (counted.length === AccessKeyGuard.MAX_FAILURES) {
      this.logger.warn(`address ${address} reached ${AccessKeyGuard.MAX_FAILURES} failed access keys in a minute`);
    }
  }
}
