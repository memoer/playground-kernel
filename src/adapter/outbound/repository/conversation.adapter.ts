import { Inject, Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import type { Kysely } from 'kysely';
import { DATABASE } from '@/adapter/outbound/kysely/database.module.js';
import type { Database } from '@/adapter/outbound/kysely/schema.js';
import type { ConversationPort, StoredConversation } from '@/application/port/outbound/conversation.port.js';

@Injectable()
export class ConversationAdapter implements ConversationPort {
  public constructor(@Inject(DATABASE) private readonly db: Kysely<Database>) {}

  public async insertByUserId(userId: string): Promise<string> {
    const row = await this.db
      .insertInto('conversations')
      .values({ user_id: userId, ended_at: null })
      .returning('id')
      .executeTakeFirstOrThrow();
    return row.id;
  }

  public async findByIdAndUserId(id: string, userId: string): Promise<StoredConversation | null> {
    const row = await this.db
      .selectFrom('conversations')
      .select(['id', 'user_id', 'last_event_seq', 'ended_at'])
      .where('id', '=', id)
      .where('user_id', '=', userId)
      .executeTakeFirst();
    if (!row) {
      return null;
    }
    return { id: row.id, userId: row.user_id, lastEventSeq: row.last_event_seq, endedAt: row.ended_at };
  }

  public async findLastEventSeqById(id: string): Promise<number | null> {
    const row = await this.db
      .selectFrom('conversations')
      .select('last_event_seq')
      .where('id', '=', id)
      .executeTakeFirst();
    return row?.last_event_seq ?? null;
  }

  public async updateEndedAtById(id: string): Promise<void> {
    await this.db
      .updateTable('conversations')
      .set({ ended_at: sql<Date>`COALESCE(ended_at, now())` })
      .where('id', '=', id)
      .execute();
  }

  public async deleteById(id: string): Promise<void> {
    await this.db.deleteFrom('conversations').where('id', '=', id).execute();
  }
}
