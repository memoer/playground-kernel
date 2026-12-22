import type { FailureCode } from '@/domain/enums/run-outcome.js';

export class RunFailedError extends Error {
  public constructor(
    public readonly code: FailureCode,
    options?: ErrorOptions,
  ) {
    super(code, options);
  }
}
