import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Controller, Get, Header, NotFoundException, Param, Res } from '@nestjs/common';
import type { Response } from 'express';
import { projectPath } from '@/lib/project-path.js';
import { Public } from '../shared/public.decorator.js';

@Controller()
@Public()
export class GetPageController {
  @Get()
  @Header('Cache-Control', 'no-cache')
  @Header('Content-Type', 'text/html; charset=utf-8')
  public index(): Promise<string> {
    return this.read('index.html');
  }

  @Get(':file')
  @Header('Cache-Control', 'no-cache')
  public asset(@Param('file') file: string, @Res({ passthrough: true }) response: Response): Promise<string> {
    const types: Record<string, string> = {
      'app.js': 'text/javascript; charset=utf-8',
      'style.css': 'text/css; charset=utf-8',
    };
    if (!Object.hasOwn(types, file)) {
      throw new NotFoundException();
    }
    response.type(types[file] ?? 'text/plain');
    return this.read(file);
  }

  private read(file: string): Promise<string> {
    const publicFolder = projectPath('public');
    return readFile(join(publicFolder, file), 'utf8');
  }
}
