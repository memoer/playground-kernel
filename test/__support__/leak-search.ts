import { sql, type Kysely } from 'kysely';
import type { Database } from '@/adapter/outbound/kysely/schema.js';

export class LeakSearch {
  public static forms(secret: string): Record<string, string> {
    return {
      raw: secret,
      json: JSON.stringify(secret).slice(1, -1),
      urlComponent: encodeURIComponent(secret),
      urlForm: new URLSearchParams({ p: secret }).toString().slice(2),
      base64: Buffer.from(secret).toString('base64'),
    };
  }

  public static find(haystacks: string[], secret: string): string[] {
    return Object.entries(LeakSearch.forms(secret))
      .filter(([, form]) => haystacks.some((text) => text.includes(form)))
      .map(([name]) => name);
  }

  public static async dumpTables(db: Kysely<Database>): Promise<string[]> {
    const tables = await sql<{ table_name: string }>`
      SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE'`.execute(
      db,
    );
    const perTable = await Promise.all(
      tables.rows.map(async ({ table_name: table }) => {
        const rows = await sql<{ row: unknown }>`SELECT to_jsonb(t) AS row FROM ${sql.table(table)} t`.execute(db);
        return rows.rows.flatMap(({ row }) => [JSON.stringify(row), ...LeakSearch.stringsIn(row)]);
      }),
    );
    return perTable.flat();
  }

  private static stringsIn(value: unknown): string[] {
    if (typeof value === 'string') {
      return [value];
    } else if (Array.isArray(value)) {
      return value.flatMap((item) => LeakSearch.stringsIn(item));
    } else if (value !== null && typeof value === 'object') {
      return Object.values(value).flatMap((item) => LeakSearch.stringsIn(item));
    } else {
      return [];
    }
  }
}
