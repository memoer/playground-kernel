import { Controller, Get, Inject, NotFoundException, Param, Query, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import { GET_EVENTS, type GetEvents } from '@/application/port/inbound/get-events.port.js';
import type { UserRecord } from '@/application/port/outbound/user.port.js';
import { AccessKeyGuard } from '../shared/access-key.guard.js';
import { CurrentUser } from '../shared/current-user.decorator.js';
import { UuidParamPipe } from '../shared/uuid-param.pipe.js';

const afterSchema = z.coerce.number().int().min(0).default(0);

@Controller('conversations/:id/events')
@UseGuards(AccessKeyGuard)
export class GetEventsController {
  public constructor(@Inject(GET_EVENTS) private readonly getEvents: GetEvents) {}

  @Get()
  public async handle(
    @CurrentUser() user: UserRecord,
    @Param('id', UuidParamPipe) id: string,
    @Query('after', { schema: afterSchema }) after: number,
  ): Promise<{ events: object[] }> {
    const result = await this.getEvents.execute({ userId: user.id, conversationId: id, after });
    if (result.status === 'not_found') {
      throw new NotFoundException();
    }
    return { events: result.events };
  }
}
