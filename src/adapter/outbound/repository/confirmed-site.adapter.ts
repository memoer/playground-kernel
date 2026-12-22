import { Inject, Injectable } from '@nestjs/common';
import type { Kysely } from 'kysely';
import type { ConfirmedSite, ConfirmedSitePort } from '@/application/port/outbound/confirmed-site.port.js';
import { DATABASE } from '@/adapter/outbound/kysely/database.module.js';
import type { Database } from '@/adapter/outbound/kysely/schema.js';

@Injectable()
export class ConfirmedSiteAdapter implements ConfirmedSitePort {
  private static readonly COLUMNS = ['user_id', 'host', 'name', 'name_key', 'url'] as const;

  public constructor(@Inject(DATABASE) private readonly db: Kysely<Database>) {}

  public async findByUserIdAndNameKey(userId: string, nameKey: string): Promise<ConfirmedSite[]> {
    const rows = await this.db
      .selectFrom('confirmed_sites')
      .select(ConfirmedSiteAdapter.COLUMNS)
      .where('user_id', '=', userId)
      .where('name_key', '=', nameKey)
      .orderBy('created_at')
      .orderBy('host')
      .execute();
    return rows.map((row) => ConfirmedSiteAdapter.toSite(row));
  }

  public async findByUserIdAndHost(userId: string, host: string): Promise<ConfirmedSite | null> {
    const row = await this.db
      .selectFrom('confirmed_sites')
      .select(ConfirmedSiteAdapter.COLUMNS)
      .where('user_id', '=', userId)
      .where('host', '=', host)
      .executeTakeFirst();
    return row ? ConfirmedSiteAdapter.toSite(row) : null;
  }

  public async existsByUserIdAndHost(userId: string, host: string): Promise<boolean> {
    const row = await this.db
      .selectFrom('confirmed_sites')
      .select('host')
      .where('user_id', '=', userId)
      .where('host', '=', host)
      .executeTakeFirst();
    return row !== undefined;
  }

  public async insert(site: ConfirmedSite): Promise<void> {
    await this.db
      .insertInto('confirmed_sites')
      .values({
        user_id: site.userId,
        host: site.host,
        name: site.name,
        name_key: site.nameKey,
        url: site.url,
      })
      .onConflict((conflict) => conflict.columns(['user_id', 'host']).doNothing())
      .execute();
  }

  private static toSite(row: {
    user_id: string;
    host: string;
    name: string;
    name_key: string;
    url: string;
  }): ConfirmedSite {
    return { userId: row.user_id, host: row.host, name: row.name, nameKey: row.name_key, url: row.url };
  }
}
