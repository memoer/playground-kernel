import { Controller, Get } from '@nestjs/common';
import { Public } from '../shared/public.decorator.js';

@Controller('health')
@Public()
export class GetHealthController {
  @Get()
  public control(): { status: 'ok' } {
    return { status: 'ok' };
  }
}
