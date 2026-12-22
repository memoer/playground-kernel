import { execFile } from 'node:child_process';
import { chmod, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { z } from 'zod';

export interface SetupDeps {
  readonly cwd: string;
  readonly kernel: KernelCli;
  readonly print: (line: string) => void;
}

class SetupFailure extends Error {}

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

export class SetupKernel {
  private static readonly ENVIRONMENTS = ['staging', 'production'] as const;
  private static readonly KEY_DAYS = '90';

  public constructor(private readonly deps: SetupDeps) {}

  public async run(argv: string[]): Promise<number> {
    try {
      const environment = this.parseEnvironment(argv);
      await this.setup(environment);
      return 0;
    } catch (error) {
      if (error instanceof SetupFailure) {
        this.deps.print(error.message);
        return 1;
      }
      throw error;
    }
  }

  private parseEnvironment(argv: string[]): (typeof SetupKernel.ENVIRONMENTS)[number] {
    const [first] = argv;
    const found = SetupKernel.ENVIRONMENTS.find((name) => name === first);
    if (argv.length !== 1 || found === undefined) {
      throw new SetupFailure('사용법: pnpm setup:kernel <staging|production>');
    }
    return found;
  }

  private async setup(environment: (typeof SetupKernel.ENVIRONMENTS)[number]): Promise<void> {
    const projectId = await this.findOrCreateProject(environment);
    const path = join(this.deps.cwd, `.env.${environment}`);
    const existing = await this.readSettings(path);
    const holdsKey = this.valueOf(existing, 'KERNEL_API_KEY') !== undefined;
    const keyName = `browser-agent-${environment}`;
    const keyId = await this.findKeyId(keyName, projectId);

    if (keyId !== undefined && holdsKey) {
      this.deps.print(`이미 준비되어 있습니다: 키 ${keyName} 과 설정 파일 .env.${environment}`);
      return;
    } else if (keyId !== undefined) {
      throw new SetupFailure(
        [
          `Kernel에 키 ${keyName} 이 이미 있지만 .env.${environment} 에는 키가 없습니다. 키 값은 만들 때 한 번만 보이므로 다시 읽을 수 없습니다.`,
          `새 키로 바꾸려면 다음을 실행하고, 출력된 key 값을 .env.${environment} 의 KERNEL_API_KEY 에 넣으세요.`,
          `kernel api-keys rotate ${keyId} -o json`,
        ].join('\n'),
      );
    }

    const secret = await this.createKey(keyName, projectId).catch((error: unknown) => {
      throw this.refusedKey(keyName, projectId, error);
    });
    await this.writeSettings(path, existing, {
      APP_ENV: environment,
      KERNEL_API_KEY: secret,
      KERNEL_PROJECT_ID: projectId,
    });
    this.deps.print(
      `키 ${keyName} 을 만들고 .env.${environment} 에 저장했습니다. (프로젝트 ${projectId}, 유효기간 ${SetupKernel.KEY_DAYS}일)`,
    );
  }

  private async findOrCreateProject(environment: (typeof SetupKernel.ENVIRONMENTS)[number]): Promise<string> {
    const projects = await this.listProjects();
    const named = projects.find((project) => project.name === environment);
    if (named !== undefined) {
      return named.id;
    }
    const [only] = projects;
    if (environment === 'staging' && projects.length === 1 && only !== undefined) {
      return only.id;
    }

    try {
      await this.deps.kernel.run(['projects', 'create', environment]);
    } catch (error) {
      throw new SetupFailure(this.refusedProject(environment, error), { cause: error });
    }
    const created = (await this.listProjects()).find((project) => project.name === environment);
    if (created === undefined) {
      throw new SetupFailure(`프로젝트 ${environment} 을 만들었지만 목록에서 찾지 못했습니다.`);
    }
    return created.id;
  }

  private refusedProject(environment: string, error: unknown): string {
    const detail = error instanceof KernelCliError ? error.detail : '';
    return [
      `Kernel이 프로젝트 ${environment} 만들기를 거절했습니다. 현재 요금제(Free)는 프로젝트를 하나만 허용합니다. 프로젝트를 여러 개 쓰려면 Start-Up 요금제로 올려야 합니다.`,
      `업그레이드한 뒤 같은 명령을 다시 실행하세요. Kernel 응답: ${detail}`,
    ].join('\n');
  }

  private refusedKey(keyName: string, projectId: string, error: unknown): unknown {
    if (!(error instanceof KernelCliError) || !/api_keys:create|insufficient_scope/i.test(error.detail)) {
      return error;
    }
    return new SetupFailure(
      [
        'Kernel 로그인(OAuth)으로는 API 키를 만들 수 없습니다 (api_keys:create 권한 없음). Kernel 대시보드에서 키를 직접 만들어야 합니다.',
        `키 이름 ${keyName}, 프로젝트 ${projectId}, 유효기간 ${SetupKernel.KEY_DAYS}일, 권한은 전체 권한(Full access)으로 두고 프로젝트를 ${projectId} 하나로 제한합니다.`,
        '대시보드의 제한 모드(Restricted)에는 Browsers, Profiles, Vaults, Proxies 권한만 있고 Tasks(작업)와 리포트 권한이 없어서, 제한 모드 키로는 서버가 하는 호출이 일부 막힙니다.',
        `만든 키 값을 설정 파일의 KERNEL_API_KEY= 에 넣고 APP_ENV, KERNEL_PROJECT_ID=${projectId}, DATABASE_URL 도 함께 적으세요. 키 값은 만들 때 한 번만 보입니다.`,
      ].join('\n'),
    );
  }

  private async listProjects(): Promise<{ id: string; name: string }[]> {
    const projectSchema = z.object({ id: z.string(), name: z.string() });
    const projectsSchema = z.object({ projects: z.array(projectSchema) });
    try {
      const out = await this.deps.kernel.run(['projects', 'list', '-o', 'json']);
      return projectsSchema.parse(JSON.parse(out)).projects;
    } catch (error) {
      if (error instanceof KernelCliError && error.missing) {
        throw new SetupFailure('kernel 명령을 찾을 수 없습니다. Kernel CLI를 설치한 뒤 다시 실행하세요.', {
          cause: error,
        });
      } else if (error instanceof KernelCliError) {
        throw new SetupFailure(
          `Kernel에 로그인되어 있지 않은 것 같습니다. 'kernel login' 을 실행한 뒤 다시 시도하세요. (${error.detail})`,
          { cause: error },
        );
      } else {
        throw new SetupFailure(`Kernel 프로젝트 목록 응답을 읽을 수 없습니다: ${SetupKernel.describe(error)}`, {
          cause: error,
        });
      }
    }
  }

  private async findKeyId(name: string, projectId: string): Promise<string | undefined> {
    const keySchema = z.object({ id: z.string(), name: z.string() });
    const keysSchema = z.array(keySchema);
    const out = await this.deps.kernel.run([
      'api-keys',
      'list',
      '--name',
      name,
      '--project-id',
      projectId,
      '-o',
      'json',
    ]);
    try {
      return keysSchema.parse(JSON.parse(out)).find((key) => key.name === name)?.id;
    } catch (error) {
      throw new SetupFailure(`kernel api-keys list 응답을 읽을 수 없습니다: ${SetupKernel.describe(error)}`, {
        cause: error,
      });
    }
  }

  private async createKey(name: string, projectId: string): Promise<string> {
    const actions = [
      'browsers:create',
      'browsers:use',
      'browsers:write',
      'browsers:delete',
      'profiles:create',
      'profiles:read',
      'profiles:use',
      'profiles:write',
      'profiles:delete',
      'vaults:create',
      'vaults:read',
      'vaults:use',
      'vaults:write',
      'vaults:delete',
      'tasks:create',
      'tasks:read',
      'tasks:write',
    ];
    const policy = JSON.stringify({
      statements: actions.map((action) => ({ action, resource: `projects/${projectId}/*` })),
    });
    const out = await this.deps.kernel.run([
      'api-keys',
      'create',
      '--name',
      name,
      '--project-id',
      projectId,
      '--days-to-expire',
      SetupKernel.KEY_DAYS,
      '--policy',
      policy,
      '-o',
      'json',
    ]);
    const createdKeySchema = z.object({ key: z.string().min(1) });
    try {
      return createdKeySchema.parse(JSON.parse(out)).key;
    } catch (error) {
      throw new SetupFailure('kernel api-keys create 응답에서 키 값을 읽을 수 없습니다.', { cause: error });
    }
  }

  private static describe(error: unknown): string {
    return error instanceof Error ? error.message : 'unknown error';
  }

  private async readSettings(path: string): Promise<string[] | undefined> {
    try {
      return (await readFile(path, 'utf8')).split('\n');
    } catch (error) {
      if ((error as { code?: unknown }).code === 'ENOENT') {
        return undefined;
      }
      throw error;
    }
  }

  private valueOf(lines: string[] | undefined, name: string): string | undefined {
    const line = lines?.find((entry) => entry.startsWith(`${name}=`));
    const value = line?.slice(name.length + 1).trim();
    return value ? value : undefined;
  }

  private async writeSettings(
    path: string,
    existing: string[] | undefined,
    values: Record<string, string>,
  ): Promise<void> {
    const lines = (existing ?? []).filter((line, index, all) => !(line === '' && index === all.length - 1));
    const all = { ...values };
    const localDatabaseUrl = 'postgres://browser_agent:browser_agent@127.0.0.1:5432/browser_agent';
    if (this.valueOf(existing, 'DATABASE_URL') === undefined) {
      all.DATABASE_URL = localDatabaseUrl;
    }
    for (const [name, value] of Object.entries(all)) {
      const at = lines.findIndex((line) => line.startsWith(`${name}=`));
      if (at >= 0) {
        lines[at] = `${name}=${value}`;
      } else {
        lines.push(`${name}=${value}`);
      }
    }
    if (existing !== undefined) {
      await chmod(path, 0o600);
    }
    await writeFile(path, `${lines.join('\n')}\n`, { mode: 0o600 });
    await chmod(path, 0o600);
  }
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await new SetupKernel({
    cwd: process.cwd(),
    kernel: new KernelCli(process.env),
    print: (line) => console.log(line),
  }).run(process.argv.slice(2));
}
