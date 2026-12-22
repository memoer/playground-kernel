import { pathToFileURL } from 'node:url';
import type { Kysely } from 'kysely';
import { Migrator } from 'kysely/migration';
import { DatabaseModule } from '@/adapter/outbound/kysely/database.module.js';
import { SqlFileMigrationProvider } from '@/adapter/outbound/kysely/migrations.js';
import type { Database } from '@/adapter/outbound/kysely/schema.js';

export class Migrate {
  public constructor(private readonly db: Kysely<Database>) {}

  public async toLatest(): Promise<string[]> {
    const migrator = new Migrator({ db: this.db, provider: new SqlFileMigrationProvider() });
    const { error, results } = await migrator.migrateToLatest();
    if (error) {
      throw error instanceof Error ? error : new Error('migration failed', { cause: error });
    }
    return (results ?? []).map((result) => result.migrationName);
  }
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const connectionString = process.env['DATABASE_URL'];
  if (!connectionString) {
    console.error('migration failed', new Error('DATABASE_URL is not set'));
    process.exit(1);
  }
  const db = DatabaseModule.createDatabase(connectionString);
  try {
    const applied = await new Migrate(db).toLatest();
    console.log(`migrated: ${applied.length === 0 ? 'already up to date' : applied.join(', ')}`);
  } catch (error) {
    console.error('migration failed', error);
    process.exitCode = 1;
  } finally {
    await db.destroy();
  }
}
