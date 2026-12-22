import { HttpException } from '@nestjs/common';

export class ApiException extends HttpException {
  public constructor(
    status: number,
    public readonly code: string,
    message: string,
  ) {
    super({ code, message }, status);
  }
}
