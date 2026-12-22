import { createDatabase } from '@/adapter/outbound/kysely/database.module.js';
import { migrateToLatest } from '@/adapter/outbound/kysely/migrations.js';

async function main(): Promise<void> {
  const connectionString = process.env['DATABASE_URL'];
  if (!connectionString) {
    throw new Error('DATABASE_URL is not set');
  }
  const db = createDatabase(connectionString);
  try {
    const applied = await migrateToLatest(db);
    console.log(`migrated: ${applied.length === 0 ? 'already up to date' : applied.join(', ')}`);
  } finally {
    await db.destroy();
  }
}

main().catch((error: unknown) => {
  console.error('migration failed', error);
  process.exit(1);
});
