import { Inject, Injectable } from '@nestjs/common';
import type { Kysely } from 'kysely';
import type { UserPort, UserRecord } from '@/application/port/outbound/user.port.js';
import type { PermissionLevel } from '@/domain/enums/permission-level.js';
import { DATABASE } from '@/adapter/outbound/kysely/database.module.js';
import type { Database } from '@/adapter/outbound/kysely/schema.js';

interface UserRow {
  id: string;
  display_name: string;
  permission_level: PermissionLevel;
}

@Injectable()
export class UserAdapter implements UserPort {
  public constructor(@Inject(DATABASE) private readonly db: Kysely<Database>) {}

  public async findActiveByAccessKeyHash(accessKeyHash: string): Promise<UserRecord | null> {
    const row = await this.db
      .selectFrom('users')
      .select(['id', 'display_name', 'permission_level'])
      .where('access_key_hash', '=', accessKeyHash)
      .where('revoked_at', 'is', null)
      .executeTakeFirst();
    return row === undefined ? null : this.toRecord(row);
  }

  public async findAllIds(): Promise<string[]> {
    const rows = await this.db.selectFrom('users').select('id').execute();
    return rows.map((row) => row.id);
  }

  public async add(displayName: string, accessKeyHash: string): Promise<UserRecord> {
    const row = await this.db
      .insertInto('users')
      .values({ display_name: displayName, access_key_hash: accessKeyHash, revoked_at: null })
      .returning(['id', 'display_name', 'permission_level'])
      .executeTakeFirstOrThrow();
    return this.toRecord(row);
  }

  public async updatePermissionLevelById(id: string, permissionLevel: PermissionLevel): Promise<void> {
    await this.db.updateTable('users').set({ permission_level: permissionLevel }).where('id', '=', id).execute();
  }

  private toRecord(row: UserRow): UserRecord {
    return { id: row.id, displayName: row.display_name, permissionLevel: row.permission_level };
  }
}
