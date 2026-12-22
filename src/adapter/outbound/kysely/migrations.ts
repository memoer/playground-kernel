import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Kysely, sql } from 'kysely';
import { Migrator } from 'kysely/migration';
import type { Migration, MigrationProvider } from 'kysely/migration';
import { projectPath } from '@/lib/project-path.js';
import type { Database } from './schema.js';

class SqlFileMigrationProvider implements MigrationProvider {
  public getMigrations(): Promise<Record<string, Migration>> {
    const names = ['0001-create-tables', '0002-well-known-sites', '0003-agent-texts'];
    const directory = projectPath('resources', 'sql');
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

export async function migrateToLatest(db: Kysely<Database>): Promise<string[]> {
  const migrator = new Migrator({ db, provider: new SqlFileMigrationProvider() });
  const { error, results } = await migrator.migrateToLatest();
  if (error) {
    throw error instanceof Error ? error : new Error('migration failed', { cause: error });
  }
  return (results ?? []).map((result) => result.migrationName);
}

export async function listPendingMigrations(db: Kysely<Database>): Promise<string[]> {
  const migrator = new Migrator({ db, provider: new SqlFileMigrationProvider() });
  const migrations = await migrator.getMigrations();
  return migrations.filter((migration) => migration.executedAt === undefined).map((migration) => migration.name);
}
