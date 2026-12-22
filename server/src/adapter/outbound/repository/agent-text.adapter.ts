import { Inject, Injectable } from '@nestjs/common';
import type { Kysely } from 'kysely';
import type { AgentTextData, AgentTextPort } from '@/application/port/outbound/agent-text.port.js';
import { DATABASE } from '@/adapter/outbound/kysely/database.module.js';
import type { Database } from '@/adapter/outbound/kysely/schema.js';

@Injectable()
export class AgentTextAdapter implements AgentTextPort {
  public constructor(@Inject(DATABASE) private readonly db: Kysely<Database>) {}

  public async findAll(): Promise<AgentTextData> {
    return this.db
      .transaction()
      .setIsolationLevel('repeatable read')
      .execute(async (trx) => {
        const texts = await trx
          .selectFrom('agent_texts')
          .select(['key', 'content'])
          .distinctOn('key')
          .orderBy('key')
          .orderBy('version', 'desc')
          .execute();
        const words = await trx
          .selectFrom('agent_words')
          .select(['kind', 'word'])
          .orderBy('kind')
          .orderBy('word')
          .execute();
        return { texts, words };
      });
  }
}
