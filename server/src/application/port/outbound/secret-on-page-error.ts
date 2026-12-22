export class SecretOnPageError extends Error {
  public readonly code = 'SECRET_ON_PAGE';

  public constructor() {
    super('SECRET_ON_PAGE');
  }
}
