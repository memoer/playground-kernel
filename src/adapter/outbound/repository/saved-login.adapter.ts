import { Inject, Injectable } from '@nestjs/common';
import type { Kysely, Selectable } from 'kysely';
import type {
  NewSavedLogin,
  SavedLogin,
  SavedLoginPort,
  SavedLoginStatus,
} from '@/application/port/outbound/saved-login.port.js';
import { DATABASE } from '../kysely/database.module.js';
import type { Database, SavedLoginsTable } from '../kysely/schema.js';

@Injectable()
export class SavedLoginAdapter implements SavedLoginPort {
  public constructor(@Inject(DATABASE) private readonly db: Kysely<Database>) {}

  public async findByUserIdAndLoginHost(userId: string, loginHost: string): Promise<SavedLogin | null> {
    const row = await this.db
      .selectFrom('saved_logins')
      .selectAll()
      .where('user_id', '=', userId)
      .where('login_host', '=', loginHost)
      .executeTakeFirst();
    return row ? this.toLogin(row) : null;
  }

  public async findAllByUserId(userId: string): Promise<SavedLogin[]> {
    const rows = await this.db
      .selectFrom('saved_logins')
      .selectAll()
      .where('user_id', '=', userId)
      .orderBy('created_at')
      .execute();
    return rows.map((row) => this.toLogin(row));
  }

  public async findAllByStatuses(statuses: SavedLoginStatus[]): Promise<SavedLogin[]> {
    const rows = await this.db
      .selectFrom('saved_logins')
      .selectAll()
      .where('status', 'in', statuses)
      .orderBy('created_at')
      .execute();
    return rows.map((row) => this.toLogin(row));
  }

  public async findAllByUserIdAndStatuses(userId: string, statuses: SavedLoginStatus[]): Promise<SavedLogin[]> {
    const rows = await this.db
      .selectFrom('saved_logins')
      .selectAll()
      .where('user_id', '=', userId)
      .where('status', 'in', statuses)
      .orderBy('created_at')
      .execute();
    return rows.map((row) => this.toLogin(row));
  }

  public async findAllByRunIdAndStatuses(runId: string, statuses: SavedLoginStatus[]): Promise<SavedLogin[]> {
    const rows = await this.db
      .selectFrom('saved_logins')
      .selectAll()
      .where('run_id', '=', runId)
      .where('status', 'in', statuses)
      .orderBy('created_at')
      .execute();
    return rows.map((row) => this.toLogin(row));
  }

  public async findAllUserIds(): Promise<string[]> {
    const rows = await this.db.selectFrom('users').select('id').execute();
    return rows.map((row) => row.id);
  }

  public async insertCollecting(login: NewSavedLogin): Promise<SavedLogin> {
    const row = await this.db
      .insertInto('saved_logins')
      .values({
        user_id: login.userId,
        login_host: login.loginHost,
        item_key: login.itemKey,
        item_id: null,
        run_id: login.runId,
        status: 'collecting',
      })
      .onConflict((conflict) =>
        conflict
          .columns(['user_id', 'login_host'])
          .doUpdateSet({ status: 'collecting', run_id: login.runId, item_key: login.itemKey }),
      )
      .returningAll()
      .executeTakeFirstOrThrow();
    return this.toLogin(row);
  }

  public async updateItemIdById(id: string, itemId: string): Promise<void> {
    await this.db.updateTable('saved_logins').set({ item_id: itemId }).where('id', '=', id).execute();
  }

  public async updateStatusById(id: string, status: SavedLoginStatus): Promise<void> {
    await this.db.updateTable('saved_logins').set({ status }).where('id', '=', id).execute();
  }

  public async updateRunIdById(id: string, runId: string): Promise<void> {
    await this.db.updateTable('saved_logins').set({ run_id: runId }).where('id', '=', id).execute();
  }

  public async deleteById(id: string): Promise<void> {
    await this.db.deleteFrom('saved_logins').where('id', '=', id).execute();
  }

  public async deleteAllByUserId(userId: string): Promise<void> {
    await this.db.deleteFrom('saved_logins').where('user_id', '=', userId).execute();
  }

  private toLogin(row: Selectable<SavedLoginsTable>): SavedLogin {
    return {
      id: row.id,
      userId: row.user_id,
      loginHost: row.login_host,
      itemKey: row.item_key,
      itemId: row.item_id,
      runId: row.run_id,
      status: row.status,
    };
  }
}
