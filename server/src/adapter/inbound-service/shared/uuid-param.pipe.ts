import { Injectable, NotFoundException } from '@nestjs/common';
import type { PipeTransform } from '@nestjs/common';

@Injectable()
export class UuidParamPipe implements PipeTransform<string, string> {
  public transform(value: string): string {
    const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    if (!uuid.test(value)) {
      throw new NotFoundException();
    }
    return value;
  }
}
