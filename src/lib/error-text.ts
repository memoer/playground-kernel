export class ErrorText {
  private static readonly MAX_CAUSES = 5;

  public static of(error: unknown): string {
    return ErrorText.chain(error, ErrorText.MAX_CAUSES).join(' <- caused by ');
  }

  private static chain(error: unknown, remaining: number): string[] {
    if (error === undefined || remaining === 0) {
      return [];
    } else if (error instanceof Error) {
      return [`${error.name}: ${error.message}`, ...ErrorText.chain(error.cause, remaining - 1)];
    } else {
      return [`non-error thrown (${typeof error})`];
    }
  }
}
