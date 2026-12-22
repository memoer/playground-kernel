import { Module, StandardSchemaValidationPipe } from '@nestjs/common';
import type { MiddlewareConsumer, NestModule } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, APP_PIPE } from '@nestjs/core';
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
import { GetAssetController } from '@/adapter/inbound-service/page/get-asset.controller.js';
import { GetPageController } from '@/adapter/inbound-service/page/get-page.controller.js';
import { AccessKeyGuard } from '@/adapter/inbound-service/shared/access-key.guard.js';
import { HttpErrorFilter } from '@/adapter/inbound-service/shared/http-error.filter.js';
import { RequestLimits } from '@/adapter/inbound-service/shared/request-limits.js';
import { UserThrottlerGuard } from '@/adapter/inbound-service/shared/user-throttler.guard.js';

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
    GetPageController,
    GetAssetController,
  ],
  providers: [
    { provide: APP_GUARD, useClass: AccessKeyGuard },
    { provide: APP_GUARD, useClass: UserThrottlerGuard },
    { provide: APP_FILTER, useClass: HttpErrorFilter },
    { provide: APP_PIPE, useClass: StandardSchemaValidationPipe },
  ],
})
export class AdapterInboundServiceModule implements NestModule {
  public configure(consumer: MiddlewareConsumer): void {
    const kernelFrames = [
      'https://*.onkernel.com',
      'https://*.kernel.sh',
      'https://*.onkernel.com:8443',
      'https://*.kernel.sh:8443',
    ];
    const securityHeaders = helmet({
      contentSecurityPolicy: {
        useDefaults: false,
        directives: {
          defaultSrc: ["'none'"],
          scriptSrc: ["'self'"],
          styleSrc: ["'self'"],
          imgSrc: ["'self'", 'blob:'],
          connectSrc: ["'self'"],
          frameSrc: kernelFrames,
          frameAncestors: ["'none'"],
          baseUri: ["'none'"],
          formAction: ["'self'"],
          objectSrc: ["'none'"],
        },
      },
      referrerPolicy: { policy: 'strict-origin' },
      frameguard: { action: 'deny' },
      crossOriginOpenerPolicy: false,
    });
    consumer.apply(securityHeaders).forRoutes('{*path}');
  }
}
