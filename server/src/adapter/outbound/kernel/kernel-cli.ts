import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { KernelCliError } from './kernel-cli-error.js';

export class KernelCli {
  public constructor(private readonly env: NodeJS.ProcessEnv) {}

  public async run(args: string[]): Promise<string> {
    const execFileAsync = promisify(execFile);
    try {
      const { stdout } = await execFileAsync('kernel', args, {
        env: this.env,
        maxBuffer: 10 * 1024 * 1024,
        timeout: 60_000,
      });
      return stdout;
    } catch (error) {
      throw new KernelCliError(args, error);
    }
  }
}
