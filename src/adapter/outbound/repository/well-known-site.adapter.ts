import { Inject, Injectable } from '@nestjs/common';
import type { Kysely } from 'kysely';
import type { WellKnownSite, WellKnownSitePort } from '@/application/port/outbound/well-known-site.port.js';
import { DATABASE } from '@/adapter/outbound/kysely/database.module.js';
import type { Database } from '@/adapter/outbound/kysely/schema.js';

@Injectable()
export class WellKnownSiteAdapter implements WellKnownSitePort {
  public constructor(@Inject(DATABASE) private readonly db: Kysely<Database>) {}

  public async findAll(): Promise<WellKnownSite[]> {
    const rows = await this.db
      .selectFrom('well_known_sites')
      .select(['name', 'aliases', 'category', 'home_url', 'login_url', 'notes'])
      .orderBy('created_at')
      .orderBy('name')
      .execute();
    return rows.map((row) => ({
      name: row.name,
      aliases: row.aliases,
      category: row.category,
      homeUrl: row.home_url,
      loginUrl: row.login_url,
      notes: row.notes,
    }));
  }
}
