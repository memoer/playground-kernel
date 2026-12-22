import { Inject, Module, StandardSchemaValidationPipe } from '@nestjs/common';
import type { MiddlewareConsumer, NestModule } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, APP_PIPE } from '@nestjs/core';
import cors from 'cors';
import helmet from 'helmet';
import { AnswerQuestionController } from '@/adapter/inbound-service/conversations/answer-question.controller.js';
import { CancelRunController } from '@/adapter/inbound-service/conversations/cancel-run.controller.js';
import { CreateConversationController } from '@/adapter/inbound-service/conversations/create-conversation.controller.js';
import { DeleteConversationController } from '@/adapter/inbound-service/conversations/delete-conversation.controller.js';
import { GetConversationController } from '@/adapter/inbound-service/conversations/get-conversation.controller.js';
import { GetEventsController } from '@/adapter/inbound-service/conversations/get-events.controller.js';
import { GetImageController } from '@/adapter/inbound-service/conversations/get-image.controller.js';
import { GetQuestionLinkController } from '@/adapter/inbound-service/conversations/get-question-link.controller.js';
import { SendMessageController } from '@/adapter/inbound-service/conversations/send-message.controller.js';
import { GetHealthController } from '@/adapter/inbound-service/health/get-health.controller.js';
import { DeleteMyLoginsController } from '@/adapter/inbound-service/me/delete-my-logins.controller.js';
import { GetMeController } from '@/adapter/inbound-service/me/get-me.controller.js';
import { UpdateMyPermissionController } from '@/adapter/inbound-service/me/update-my-permission.controller.js';
import { AccessKeyGuard } from '@/adapter/inbound-service/shared/access-key.guard.js';
import { HttpErrorFilter } from '@/adapter/inbound-service/shared/http-error.filter.js';
import { RequestLimits } from '@/adapter/inbound-service/shared/request-limits.js';
import { UserThrottlerGuard } from '@/adapter/inbound-service/shared/user-throttler.guard.js';
import { SETTINGS, type Settings } from '@/settings.js';

@Module({
  imports: [RequestLimits.module()],
  controllers: [
    GetHealthController,
    GetMeController,
    UpdateMyPermissionController,
    DeleteMyLoginsController,
    CreateConversationController,
    GetConversationController,
    DeleteConversationController,
    SendMessageController,
    GetEventsController,
    GetImageController,
    GetQuestionLinkController,
    AnswerQuestionController,
    CancelRunController,
  ],
  providers: [
    { provide: APP_GUARD, useClass: AccessKeyGuard },
    { provide: APP_GUARD, useClass: UserThrottlerGuard },
    { provide: APP_FILTER, useClass: HttpErrorFilter },
    { provide: APP_PIPE, useClass: StandardSchemaValidationPipe },
  ],
})
export class AdapterInboundServiceModule implements NestModule {
  public constructor(@Inject(SETTINGS) private readonly settings: Settings) {}

  public configure(consumer: MiddlewareConsumer): void {
    const allowOrigins = cors({
      origin: [...this.settings.corsOrigins],
      methods: ['GET', 'POST', 'PUT', 'DELETE'],
      allowedHeaders: ['Authorization', 'Content-Type'],
      credentials: false,
      optionsSuccessStatus: 204,
    });
    const securityHeaders = helmet({
      contentSecurityPolicy: {
        useDefaults: false,
        directives: { defaultSrc: ["'none'"], frameAncestors: ["'none'"] },
      },
      referrerPolicy: { policy: 'no-referrer' },
      frameguard: { action: 'deny' },
      crossOriginOpenerPolicy: false,
      crossOriginResourcePolicy: { policy: 'cross-origin' },
    });
    consumer.apply(allowOrigins, securityHeaders).forRoutes('{*path}');
  }
}
