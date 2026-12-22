import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Kysely, sql } from 'kysely';
import type { Migration, MigrationProvider } from 'kysely/migration';
import { ProjectPath } from '@/lib/project-path.js';

export class SqlFileMigrationProvider implements MigrationProvider {
  public getMigrations(): Promise<Record<string, Migration>> {
    const names = ['0001-create-tables', '0002-well-known-sites', '0003-agent-texts'];
    const directory = ProjectPath.resolve('resources', 'sql');
    return Promise.resolve(
      Object.fromEntries(
        names.map((name) => [
          name,
          {
            up: async (db: Kysely<unknown>): Promise<void> => {
              const text = await readFile(join(directory, `${name}.sql`), 'utf8');
              await sql.raw(text).execute(db);
            },
          },
        ]),
      ),
    );
  }
}
