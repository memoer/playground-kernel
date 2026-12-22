import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Controller, Get, Header } from '@nestjs/common';
import { ProjectPath } from '@/lib/project-path.js';
import { Public } from '@/adapter/inbound-service/shared/public.decorator.js';

@Controller()
@Public()
export class GetPageController {
  @Get()
  @Header('Cache-Control', 'no-cache')
  @Header('Content-Type', 'text/html; charset=utf-8')
  public control(): Promise<string> {
    const publicFolder = ProjectPath.resolve('public');
    return readFile(join(publicFolder, 'index.html'), 'utf8');
  }
}
