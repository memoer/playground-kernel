import { Inject, Injectable } from '@nestjs/common';
import type { Kysely, Selectable } from 'kysely';
import { sql } from 'kysely';
import { DATABASE } from '@/adapter/outbound/kysely/database.module.js';
import type { Database, RunsTable } from '@/adapter/outbound/kysely/schema.js';
import type {
  EndedRun,
  InterruptedRun,
  NewRun,
  RunExchange,
  RunInsertion,
  RunObservation,
  RunPort,
  RunRecord,
} from '@/application/port/outbound/run.port.js';
import type { BlockSymptom, FailureCode } from '@/domain/enums/run-outcome.js';

@Injectable()
export class RunAdapter implements RunPort {
  private static readonly ACTIVE = ['running', 'waiting_for_user'] as const;

  public constructor(@Inject(DATABASE) private readonly db: Kysely<Database>) {}

  public async insert(run: NewRun): Promise<RunInsertion> {
    const insertAttempts = 3;
    for (let attempt = 0; attempt < insertAttempts; attempt += 1) {
      const row = await this.db
        .insertInto('runs')
        .values({
          conversation_id: run.conversationId,
          user_id: run.userId,
          client_message_id: run.clientMessageId,
          user_text: run.userText,
          answer: null,
          status: 'running',
          result: null,
          failure_code: null,
          site_host: null,
          kernel_task_id: null,
          reported_at: null,
          ended_at: null,
        })
        .onConflict((conflict) => conflict.doNothing())
        .returningAll()
        .executeTakeFirst();
      if (row) {
        return { kind: 'started', run: RunAdapter.toRecord(row) };
      }
      const repeated = await this.db
        .selectFrom('runs')
        .selectAll()
        .where('conversation_id', '=', run.conversationId)
        .where('client_message_id', '=', run.clientMessageId)
        .executeTakeFirst();
      if (repeated) {
        return { kind: 'repeated', run: RunAdapter.toRecord(repeated) };
      }
      const active = await this.findActiveByUserId(run.userId);
      if (active) {
        return { kind: 'busy', run: active };
      }
    }
    throw new Error('A run could not be inserted: the unique indexes kept refusing it');
  }

  public async findActiveByUserId(userId: string): Promise<RunRecord | null> {
    const row = await this.db
      .selectFrom('runs')
      .selectAll()
      .where('user_id', '=', userId)
      .where('status', 'in', RunAdapter.ACTIVE)
      .executeTakeFirst();
    return row ? RunAdapter.toRecord(row) : null;
  }

  public async findById(runId: string): Promise<RunRecord | null> {
    const row = await this.db.selectFrom('runs').selectAll().where('id', '=', runId).executeTakeFirst();
    return row ? RunAdapter.toRecord(row) : null;
  }

  public async findHistoryByConversationId(conversationId: string): Promise<RunExchange[]> {
    const rows = await this.db
      .selectFrom('runs')
      .select(['user_text', 'answer'])
      .where('conversation_id', '=', conversationId)
      .where('answer', 'is not', null)
      .where('answer', '<>', '')
      .orderBy('created_at')
      .orderBy('id')
      .execute();
    return rows.map((row) => ({ userText: row.user_text, answer: row.answer ?? '' }));
  }

  public async findObservationsByRunId(runId: string): Promise<RunObservation[]> {
    const rows = await this.db
      .selectFrom('run_observations')
      .select(['n', 'symptom', 'host', 'occurred_at'])
      .where('run_id', '=', runId)
      .orderBy('n')
      .execute();
    return rows.map((row) => ({
      n: row.n,
      symptom: row.symptom,
      host: row.host,
      occurredAt: new Date(row.occurred_at),
    }));
  }

  public async findUnreported(): Promise<RunRecord[]> {
    const rows = await this.db
      .selectFrom('runs')
      .selectAll()
      .where('status', 'not in', RunAdapter.ACTIVE)
      .where('reported_at', 'is', null)
      .where('site_host', 'is not', null)
      .orderBy('created_at')
      .execute();
    return rows.map((row) => RunAdapter.toRecord(row));
  }

  public async updateStatus(runId: string, status: 'running' | 'waiting_for_user'): Promise<boolean> {
    const result = await this.db
      .updateTable('runs')
      .set({ status })
      .where('id', '=', runId)
      .where('status', 'in', RunAdapter.ACTIVE)
      .executeTakeFirst();
    return result.numUpdatedRows > 0n;
  }

  public async updateToEnded(runId: string, ended: EndedRun): Promise<boolean> {
    const result = await this.db
      .updateTable('runs')
      .set({
        status: ended.status,
        answer: ended.answer,
        result: ended.result,
        failure_code: ended.failureCode,
        site_host: ended.siteHost,
        replay_ids: ended.replayIds,
        ended_at: sql<Date>`now()`,
      })
      .where('id', '=', runId)
      .where('status', 'in', RunAdapter.ACTIVE)
      .executeTakeFirst();
    return result.numUpdatedRows > 0n;
  }

  public async updateUnfinishedToInterrupted(): Promise<InterruptedRun[]> {
    const rows = await this.db
      .updateTable('runs')
      .set({
        status: 'interrupted',
        result: 'unknown',
        failure_code: 'server_restarted',
        ended_at: sql<Date>`now()`,
      })
      .where('status', 'in', RunAdapter.ACTIVE)
      .returning(['id', 'conversation_id'])
      .execute();
    return rows.map((row) => ({ id: row.id, conversationId: row.conversation_id }));
  }

  public async recordObservation(runId: string, host: string, symptom: BlockSymptom): Promise<void> {
    await this.db.transaction().execute(async (trx) => {
      await sql`SELECT 1 FROM runs WHERE id = ${runId} FOR UPDATE`.execute(trx);
      await sql`
        INSERT INTO run_observations (run_id, n, symptom, host, occurred_at)
        SELECT ${runId}, COALESCE(MAX(n), 0) + 1, ${symptom}, ${host}, now()
        FROM run_observations WHERE run_id = ${runId}`.execute(trx);
    });
  }

  public async updateKernelTaskId(runId: string, taskId: string): Promise<void> {
    await this.db.updateTable('runs').set({ kernel_task_id: taskId }).where('id', '=', runId).execute();
  }

  public async updateReportedAt(runId: string): Promise<void> {
    await this.db
      .updateTable('runs')
      .set({ reported_at: sql<Date>`now()` })
      .where('id', '=', runId)
      .where('reported_at', 'is', null)
      .execute();
  }

  private static toRecord(row: Selectable<RunsTable>): RunRecord {
    return {
      id: row.id,
      conversationId: row.conversation_id,
      userId: row.user_id,
      clientMessageId: row.client_message_id,
      userText: row.user_text,
      answer: row.answer,
      status: row.status,
      result: row.result,
      failureCode: row.failure_code as FailureCode | null,
      siteHost: row.site_host,
      replayIds: row.replay_ids,
      kernelTaskId: row.kernel_task_id,
      reportedAt: row.reported_at,
      createdAt: new Date(row.created_at),
      endedAt: row.ended_at,
    };
  }
}
