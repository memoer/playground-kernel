import { PostgreSqlContainer } from '@testcontainers/postgresql';
import type { Kysely } from 'kysely';
import { DatabaseModule } from '@/adapter/outbound/kysely/database.module.js';
import type { Database } from '@/adapter/outbound/kysely/schema.js';
import { Migrate } from '../../resources/script/migrate.js';

export async function startTestDatabase(): Promise<{ db: Kysely<Database>; url: string; stop: () => Promise<void> }> {
  const container = await new PostgreSqlContainer('postgres:17-alpine').start();
  const db = DatabaseModule.createDatabase(container.getConnectionUri());
  try {
    await new Migrate(db).toLatest();
  } catch (error) {
    await db.destroy();
    await container.stop();
    throw error;
  }
  return {
    db,
    url: container.getConnectionUri(),
    stop: async () => {
      await db.destroy();
      await container.stop();
    },
  };
}
