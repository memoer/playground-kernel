import { Inject, Injectable } from '@nestjs/common';
import type { OnModuleInit } from '@nestjs/common';
import { Kysely } from 'kysely';
import { Migrator } from 'kysely/migration';
import { DATABASE } from './database.module.js';
import { SqlFileMigrationProvider } from './migrations.js';
import type { Database } from './schema.js';

@Injectable()
export class SchemaCheck implements OnModuleInit {
  private readonly migrator: Migrator;

  public constructor(@Inject(DATABASE) db: Kysely<Database>) {
    this.migrator = new Migrator({ db, provider: new SqlFileMigrationProvider() });
  }

  public async onModuleInit(): Promise<void> {
    const migrations = await this.migrator.getMigrations();
    const pending = migrations
      .filter((migration) => migration.executedAt === undefined)
      .map((migration) => migration.name);
    if (pending.length > 0) {
      throw new Error(
        `The database schema is behind the code; run the migrations first (pending: ${pending.join(', ')})`,
      );
    }
  }
}
