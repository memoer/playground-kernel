export class KernelCliError extends Error {
  public readonly missing: boolean;
  public readonly detail: string;

  public constructor(args: string[], cause: unknown) {
    const failure = cause as { code?: unknown; stderr?: string; message?: string };
    const detail = (failure.stderr || failure.message || '').trim();
    super(`kernel ${args.slice(0, 2).join(' ')} failed: ${detail}`, { cause });
    this.missing = failure.code === 'ENOENT';
    this.detail = detail;
  }
}
