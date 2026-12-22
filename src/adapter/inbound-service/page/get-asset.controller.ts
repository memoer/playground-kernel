import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Controller, Get, Header, NotFoundException, Param, Res } from '@nestjs/common';
import type { Response } from 'express';
import { ProjectPath } from '@/lib/project-path.js';
import { Public } from '@/adapter/inbound-service/shared/public.decorator.js';

@Controller()
@Public()
export class GetAssetController {
  @Get(':file')
  @Header('Cache-Control', 'no-cache')
  public control(@Param('file') file: string, @Res({ passthrough: true }) response: Response): Promise<string> {
    const types: Record<string, string> = {
      'app.js': 'text/javascript; charset=utf-8',
      'style.css': 'text/css; charset=utf-8',
    };
    if (!Object.hasOwn(types, file)) {
      throw new NotFoundException();
    }
    response.type(types[file] ?? 'text/plain');
    const publicFolder = ProjectPath.resolve('public');
    return readFile(join(publicFolder, file), 'utf8');
  }
}
