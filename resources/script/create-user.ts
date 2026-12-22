import { randomBytes } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { DatabaseModule } from '@/adapter/outbound/kysely/database.module.js';
import { UserAdapter } from '@/adapter/outbound/repository/user.adapter.js';
import type { UserPort } from '@/application/port/outbound/user.port.js';
import { AccessKey } from '@/lib/access-key.js';
import { SettingsModule } from '@/settings.js';

export interface CreateUserDeps {
  readonly appEnv: 'staging' | 'production';
  readonly users: UserPort;
  readonly print: (line: string) => void;
  readonly printError: (line: string) => void;
}

export class CreateUser {
  public constructor(private readonly deps: CreateUserDeps) {}

  public static generateAccessKey(appEnv: 'staging' | 'production'): string {
    const prefixes = { staging: 'bak_stg_', production: 'bak_prd_' } as const;
    return `${prefixes[appEnv]}${randomBytes(32).toString('base64url')}`;
  }

  public async run(argv: string[]): Promise<number> {
    const usage = 'usage: create-user "<display name>"';
    if (argv.length !== 1) {
      this.deps.printError(usage);
      return 1;
    }
    const displayName = (argv[0] as string).trim();
    if (displayName === '') {
      this.deps.printError(`display name must not be empty. ${usage}`);
      return 1;
    }
    const accessKey = CreateUser.generateAccessKey(this.deps.appEnv);
    const user = await this.deps.users.insertDisplayNameAndAccessKeyHash(displayName, AccessKey.hash(accessKey));
    this.deps.print(`created user ${user.id} (${user.displayName})`);
    this.deps.print(`access key, shown only now: ${accessKey}`);
    return 0;
  }
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const settings = SettingsModule.read(process.env);
  const db = DatabaseModule.createDatabase(settings.databaseUrl);
  try {
    process.exitCode = await new CreateUser({
      appEnv: settings.appEnv,
      users: new UserAdapter(db),
      print: (line) => console.log(line),
      printError: (line) => console.error(line),
    }).run(process.argv.slice(2));
  } finally {
    await db.destroy();
  }
}
