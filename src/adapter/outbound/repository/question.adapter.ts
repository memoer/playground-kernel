import { Inject, Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import type { Kysely } from 'kysely';
import { DATABASE } from '@/adapter/outbound/kysely/database.module.js';
import type { Database } from '@/adapter/outbound/kysely/schema.js';
import type { NewStoredQuestion, QuestionPort, StoredQuestion } from '@/application/port/outbound/question.port.js';

@Injectable()
export class QuestionAdapter implements QuestionPort {
  public constructor(@Inject(DATABASE) private readonly db: Kysely<Database>) {}

  public async insert(question: NewStoredQuestion): Promise<void> {
    await this.db
      .insertInto('questions')
      .values({
        id: question.id,
        run_id: question.runId,
        kind: question.kind,
        payload: JSON.stringify(question.payload),
        answer: null,
        expires_at: question.expiresAt,
        closed_at: null,
      })
      .execute();
  }

  public async findById(questionId: string): Promise<StoredQuestion | null> {
    const row = await this.selectRows().where('questions.id', '=', questionId).executeTakeFirst();
    return row ? this.toRow(row) : null;
  }

  public async findAllPending(): Promise<StoredQuestion[]> {
    const rows = await this.selectRows().where('questions.status', '=', 'pending').execute();
    return rows.map((row) => this.toRow(row));
  }

  public async findPendingByConversationId(conversationId: string): Promise<StoredQuestion | null> {
    const row = await this.selectRows()
      .where('runs.conversation_id', '=', conversationId)
      .where('questions.status', '=', 'pending')
      .orderBy('questions.expires_at')
      .executeTakeFirst();
    return row ? this.toRow(row) : null;
  }

  private selectRows() {
    return this.db
      .selectFrom('questions')
      .innerJoin('runs', 'runs.id', 'questions.run_id')
      .select([
        'questions.id',
        'questions.run_id',
        'runs.conversation_id',
        'runs.user_id',
        'questions.kind',
        'questions.payload',
        'questions.answer',
        'questions.status',
        'questions.expires_at',
      ]);
  }

  private toRow(
    row: Awaited<ReturnType<ReturnType<QuestionAdapter['selectRows']>['execute']>>[number],
  ): StoredQuestion {
    return {
      id: row.id,
      runId: row.run_id,
      conversationId: row.conversation_id,
      userId: row.user_id,
      kind: row.kind,
      payload: row.payload as object,
      answer: row.answer as object | null,
      status: row.status,
      expiresAt: new Date(row.expires_at),
    };
  }

  public async updateToAnswered(questionId: string, answer: object): Promise<boolean> {
    const result = await this.db
      .updateTable('questions')
      .set({ status: 'answered', answer: JSON.stringify(answer), closed_at: sql`now()` })
      .where('id', '=', questionId)
      .where('status', '=', 'pending')
      .executeTakeFirst();
    return result.numUpdatedRows > 0n;
  }

  public async updateToClosed(questionId: string, status: 'expired' | 'cancelled'): Promise<boolean> {
    const result = await this.db
      .updateTable('questions')
      .set({ status, closed_at: sql`now()` })
      .where('id', '=', questionId)
      .where('status', '=', 'pending')
      .executeTakeFirst();
    return result.numUpdatedRows > 0n;
  }
}
