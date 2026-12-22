import { Injectable } from '@nestjs/common';
import { ThrottlerGuard } from '@nestjs/throttler';
import type { AuthenticatedRequest } from './current-user.decorator.js';

@Injectable()
export class UserThrottlerGuard extends ThrottlerGuard {
  protected override getTracker(request: Record<string, unknown>): Promise<string> {
    const { currentUser, ip } = request as Partial<AuthenticatedRequest> & { ip?: string };
    return Promise.resolve(currentUser ? `user:${currentUser.id}` : `address:${ip ?? 'unknown'}`);
  }
}
