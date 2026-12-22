import { createParamDecorator } from '@nestjs/common';
import type { ExecutionContext } from '@nestjs/common';
import type { UserRecord } from '@/application/port/outbound/user.port.js';

export interface AuthenticatedRequest {
  headers: { authorization?: string };
  socket: { remoteAddress?: string };
  currentUser?: UserRecord;
}

export const CurrentUser = createParamDecorator(
  (_data: unknown, context: ExecutionContext): UserRecord | undefined =>
    context.switchToHttp().getRequest<AuthenticatedRequest>().currentUser,
);
