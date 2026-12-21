import { Inject, Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import type { Kysely } from 'kysely';
import { DATABASE } from '@/adapter/outbound/kysely/database.module.js';
import type { Database } from '@/adapter/outbound/kysely/schema.js';
import type {
  ConversationEvent,
  ConversationEventPort,
  ConversationEventType,
} from '@/application/port/outbound/conversation-event.port.js';
import type { BlockSymptom } from '@/domain/enums/run-outcome.js';

@Injectable()
export class ConversationEventAdapter implements ConversationEventPort {
  public constructor(@Inject(DATABASE) private readonly db: Kysely<Database>) {}

  public async insertNextByConversationId(
    conversationId: string,
    type: ConversationEventType,
    payload: object,
  ): Promise<number> {
    const result = await sql<{ seq: number }>`
      WITH next AS (
        UPDATE conversations SET last_event_seq = last_event_seq + 1
        WHERE id = ${conversationId}
        RETURNING id, last_event_seq
      )
      INSERT INTO conversation_events (conversation_id, seq, type, payload)
      SELECT id, last_event_seq, ${type}, ${JSON.stringify(payload)}::jsonb FROM next
      RETURNING seq`.execute(this.db);
    const row = result.rows[0];
    if (!row) {
      throw new Error(`conversation ${conversationId} not found`);
    }
    return row.seq;
  }

  public async findAllByConversationIdAfterSeq(
    conversationId: string,
    afterSeq: number,
    limit: number,
  ): Promise<ConversationEvent[]> {
    const rows = await this.db
      .selectFrom('conversation_events')
      .select(['seq', 'type', 'payload', 'created_at'])
      .where('conversation_id', '=', conversationId)
      .where('seq', '>', afterSeq)
      .orderBy('seq')
      .limit(limit)
      .execute();
    return rows.map((row) => ({
      seq: row.seq,
      type: row.type as ConversationEventType,
      payload: row.payload as object,
      createdAt: row.created_at.toISOString(),
    }));
  }

  public async insertNextObservationByRunId(runId: string, host: string, symptom: BlockSymptom): Promise<void> {
    await this.db.transaction().execute(async (trx) => {
      await sql`SELECT 1 FROM runs WHERE id = ${runId} FOR UPDATE`.execute(trx);
      await sql`
        INSERT INTO run_observations (run_id, n, symptom, host, occurred_at)
        SELECT ${runId}, COALESCE(MAX(n), 0) + 1, ${symptom}, ${host}, now()
        FROM run_observations WHERE run_id = ${runId}`.execute(trx);
    });
  }
}
