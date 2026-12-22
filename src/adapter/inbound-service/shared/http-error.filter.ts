import { Catch, HttpException, HttpStatus, Logger } from '@nestjs/common';
import type { ArgumentsHost, ExceptionFilter } from '@nestjs/common';
import type { Response } from 'express';
import { ApiException } from './api-exception.js';

interface ErrorBody {
  code: string;
  message: string;
}

@Catch()
export class HttpErrorFilter implements ExceptionFilter {
  private readonly logger = new Logger(HttpErrorFilter.name);

  public catch(exception: unknown, host: ArgumentsHost): void {
    const response = host.switchToHttp().getResponse<Response>();
    if (exception instanceof HttpException) {
      response.status(exception.getStatus()).json(this.bodyOf(exception));
      return;
    }
    this.logger.error('unhandled error', exception instanceof Error ? exception.stack : String(exception));
    response
      .status(HttpStatus.INTERNAL_SERVER_ERROR)
      .json({ code: 'INTERNAL_ERROR', message: '서버에서 문제가 생겼습니다. 잠시 뒤에 다시 시도해 주세요.' });
  }

  private bodyOf(exception: HttpException): ErrorBody {
    if (exception instanceof ApiException) {
      return { code: exception.code, message: exception.message };
    }
    switch (exception.getStatus()) {
      case HttpStatus.BAD_REQUEST:
        return { code: 'INVALID_REQUEST', message: '요청 내용이 올바르지 않습니다.' };
      case HttpStatus.NOT_FOUND:
        return { code: 'NOT_FOUND', message: '찾을 수 없습니다.' };
      case HttpStatus.TOO_MANY_REQUESTS:
        return { code: 'TOO_MANY_REQUESTS', message: '요청이 너무 많습니다. 잠시 뒤에 다시 시도해 주세요.' };
      default:
        return { code: 'INTERNAL_ERROR', message: '서버에서 문제가 생겼습니다. 잠시 뒤에 다시 시도해 주세요.' };
    }
  }
}
