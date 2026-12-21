import { pathToFileURL } from 'node:url';
import type { Kysely } from 'kysely';
import { CreateUserHandler } from '@/application/handler/create-user.handler.js';
import { EmptyDisplayNameError } from '@/application/port/inbound/create-user.port.js';
import { readSettings } from '@/lib/settings.js';
import { createDatabase } from '../outbound/kysely/database.module.js';
import type { Database } from '../outbound/kysely/schema.js';
import { UserAdapter } from '../outbound/repository/user.adapter.js';

interface CreateUserDeps {
  readonly appEnv: 'staging' | 'production';
  readonly db: Kysely<Database>;
  readonly print: (line: string) => void;
  readonly printError: (line: string) => void;
}

export async function runCreateUser(argv: string[], deps: CreateUserDeps): Promise<number> {
  const usage = 'usage: create-user "<display name>"';
  if (argv.length !== 1) {
    deps.printError(usage);
    return 1;
  }
  const handler = new CreateUserHandler(new UserAdapter(deps.db), { appEnv: deps.appEnv });
  try {
    const created = await handler.execute({ displayName: argv[0] as string });
    deps.print(`created user ${created.userId} (${created.displayName})`);
    deps.print(`access key, shown only now: ${created.accessKey}`);
    return 0;
  } catch (error) {
    if (error instanceof EmptyDisplayNameError) {
      deps.printError(`display name must not be empty. ${usage}`);
      return 1;
    }
    throw error;
  }
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const settings = readSettings(process.env);
  const db = createDatabase(settings.databaseUrl);
  try {
    process.exitCode = await runCreateUser(process.argv.slice(2), {
      appEnv: settings.appEnv,
      db,
      print: (line) => console.log(line),
      printError: (line) => console.error(line),
    });
  } finally {
    await db.destroy();
  }
}
