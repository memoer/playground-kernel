import { Inject, Injectable } from '@nestjs/common';
import type { OnModuleInit } from '@nestjs/common';
import { Kysely } from 'kysely';
import { DATABASE } from './database.module.js';
import { listPendingMigrations } from './migrations.js';
import type { Database } from './schema.js';

@Injectable()
export class SchemaCheck implements OnModuleInit {
  public constructor(@Inject(DATABASE) private readonly db: Kysely<Database>) {}

  public async onModuleInit(): Promise<void> {
    const pending = await listPendingMigrations(this.db);
    if (pending.length > 0) {
      throw new Error(
        `The database schema is behind the code; run the migrations first (pending: ${pending.join(', ')})`,
      );
    }
  }
}
