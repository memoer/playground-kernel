import { PostgreSqlContainer } from '@testcontainers/postgresql';
import type { Kysely } from 'kysely';
import { createDatabase } from '@/adapter/outbound/kysely/database.module.js';
import { migrateToLatest } from '@/adapter/outbound/kysely/migrations.js';
import type { Database } from '@/adapter/outbound/kysely/schema.js';

export async function startTestDatabase(): Promise<{ db: Kysely<Database>; url: string; stop: () => Promise<void> }> {
  const container = await new PostgreSqlContainer('postgres:17-alpine').start();
  const db = createDatabase(container.getConnectionUri());
  try {
    await migrateToLatest(db);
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
