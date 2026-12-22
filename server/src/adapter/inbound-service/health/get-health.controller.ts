import { Controller, Get } from '@nestjs/common';
import { Public } from '@/adapter/inbound-service/shared/public.decorator.js';

@Controller('health')
@Public()
export class GetHealthController {
  @Get()
  public control(): { status: 'ok' } {
    return { status: 'ok' };
  }
}
