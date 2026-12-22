export class PageReadError extends Error {
  public constructor(
    public readonly code: 'page_error' | 'page_timeout' | 'connection_lost' | 'browser_gone',
    options?: ErrorOptions,
  ) {
    super(code, options);
  }
}
