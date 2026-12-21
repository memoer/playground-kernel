import { Kysely, sql } from 'kysely';
import { Migrator } from 'kysely/migration';
import type { Migration, MigrationProvider } from 'kysely/migration';
import type { Database } from './schema.js';

class InitialSchema {
  public static async up(db: Kysely<unknown>): Promise<void> {
    await sql`
      CREATE TABLE users (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        display_name text NOT NULL,
        access_key_hash text NOT NULL UNIQUE,
        permission_level text NOT NULL DEFAULT 'ask_before_changes'
          CHECK (permission_level IN ('ask_every_time', 'ask_before_changes', 'allow_all')),
        revoked_at timestamptz,
        created_at timestamptz NOT NULL DEFAULT now()
      )`.execute(db);

    await sql`
      CREATE TABLE conversations (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id uuid NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
        last_event_seq int NOT NULL DEFAULT 0,
        ended_at timestamptz,
        created_at timestamptz NOT NULL DEFAULT now()
      )`.execute(db);
    await sql`CREATE INDEX conversations_user_id_idx ON conversations (user_id)`.execute(db);

    await sql`
      CREATE TABLE runs (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        conversation_id uuid NOT NULL REFERENCES conversations (id) ON DELETE CASCADE,
        user_id uuid NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
        client_message_id text NOT NULL,
        user_text text NOT NULL,
        answer text,
        status text NOT NULL
          CHECK (status IN ('running', 'waiting_for_user', 'completed', 'failed', 'cancelled', 'interrupted')),
        result text CHECK (result IN ('succeeded', 'failed', 'unknown')),
        failure_code text,
        site_host text,
        replay_ids text[] NOT NULL DEFAULT '{}',
        kernel_task_id text,
        reported_at timestamptz,
        ended_at timestamptz,
        created_at timestamptz NOT NULL DEFAULT now(),
        UNIQUE (conversation_id, client_message_id)
      )`.execute(db);
    await sql`
      CREATE UNIQUE INDEX runs_one_active_per_user_idx ON runs (user_id)
      WHERE status IN ('running', 'waiting_for_user')`.execute(db);

    await sql`
      CREATE TABLE run_observations (
        run_id uuid NOT NULL REFERENCES runs (id) ON DELETE CASCADE,
        n int NOT NULL,
        symptom text NOT NULL CHECK (symptom IN ('captcha', 'access_denied', 'rate_limited', 'other')),
        host text NOT NULL,
        occurred_at timestamptz NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (run_id, n)
      )`.execute(db);

    await sql`
      CREATE TABLE conversation_events (
        conversation_id uuid NOT NULL REFERENCES conversations (id) ON DELETE CASCADE,
        seq int NOT NULL,
        type text NOT NULL,
        payload jsonb NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (conversation_id, seq)
      )`.execute(db);

    await sql`
      CREATE TABLE questions (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        run_id uuid NOT NULL REFERENCES runs (id) ON DELETE CASCADE,
        kind text NOT NULL,
        payload jsonb NOT NULL,
        answer jsonb,
        status text NOT NULL DEFAULT 'pending'
          CHECK (status IN ('pending', 'answered', 'expired', 'cancelled')),
        expires_at timestamptz NOT NULL,
        closed_at timestamptz,
        created_at timestamptz NOT NULL DEFAULT now()
      )`.execute(db);
    await sql`
      CREATE UNIQUE INDEX questions_one_pending_per_run_idx ON questions (run_id)
      WHERE status = 'pending'`.execute(db);

    await sql`
      CREATE TABLE confirmed_sites (
        user_id uuid NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
        host text NOT NULL,
        name text NOT NULL,
        name_key text NOT NULL,
        url text NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (user_id, host)
      )`.execute(db);
    await sql`CREATE INDEX confirmed_sites_name_key_idx ON confirmed_sites (user_id, name_key)`.execute(db);

    await sql`
      CREATE TABLE saved_logins (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id uuid NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
        login_host text NOT NULL,
        item_key text NOT NULL,
        item_id text,
        run_id uuid REFERENCES runs (id) ON DELETE SET NULL,
        status text NOT NULL
          CHECK (status IN ('collecting', 'trial', 'kept', 'needs_update', 'deleting')),
        created_at timestamptz NOT NULL DEFAULT now(),
        UNIQUE (user_id, login_host)
      )`.execute(db);
  }
}

class CodeMigrationProvider implements MigrationProvider {
  public getMigrations(): Promise<Record<string, Migration>> {
    return Promise.resolve({ '0001_initial_schema': { up: (db) => InitialSchema.up(db) } });
  }
}

export async function migrateToLatest(db: Kysely<Database>): Promise<string[]> {
  const migrator = new Migrator({ db, provider: new CodeMigrationProvider() });
  const { error, results } = await migrator.migrateToLatest();
  if (error) {
    throw error instanceof Error ? error : new Error('migration failed', { cause: error });
  }
  return (results ?? []).map((result) => result.migrationName);
}
