import { Controller, Get, Inject, NotFoundException, Param, Query } from '@nestjs/common';
import { z } from 'zod';
import { GET_EVENTS, type GetEvents } from '@/application/port/inbound/get-events.port.js';
import type { UserRecord } from '@/application/port/outbound/user.port.js';
import { CurrentUser } from '@/adapter/inbound-service/shared/current-user.decorator.js';
import { UuidParamPipe } from '@/adapter/inbound-service/shared/uuid-param.pipe.js';

@Controller('conversations/:id/events')
export class GetEventsController {
  private static readonly afterSchema = z.coerce.number().int().min(0).default(0);

  public constructor(@Inject(GET_EVENTS) private readonly getEvents: GetEvents) {}

  @Get()
  public async control(
    @CurrentUser() user: UserRecord,
    @Param('id', UuidParamPipe) id: string,
    @Query('after', { schema: GetEventsController.afterSchema }) after: number,
  ): Promise<{ events: object[] }> {
    const result = await this.getEvents.handle({ userId: user.id, conversationId: id, after });
    if (result.status === 'not_found') {
      throw new NotFoundException();
    }
    return { events: result.events };
  }
}
