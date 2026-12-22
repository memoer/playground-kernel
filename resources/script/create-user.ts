import { pathToFileURL } from 'node:url';
import type { Kysely } from 'kysely';
import { createDatabase } from '@/adapter/outbound/kysely/database.module.js';
import type { Database } from '@/adapter/outbound/kysely/schema.js';
import { UserAdapter } from '@/adapter/outbound/repository/user.adapter.js';
import { AccessKey } from '@/lib/access-key.js';
import { readSettings } from '@/settings.js';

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
  const displayName = (argv[0] as string).trim();
  if (displayName === '') {
    deps.printError(`display name must not be empty. ${usage}`);
    return 1;
  }
  const accessKey = AccessKey.generate(deps.appEnv);
  const user = await new UserAdapter(deps.db).insertDisplayNameAndAccessKeyHash(displayName, AccessKey.hash(accessKey));
  deps.print(`created user ${user.id} (${user.displayName})`);
  deps.print(`access key, shown only now: ${accessKey}`);
  return 0;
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
