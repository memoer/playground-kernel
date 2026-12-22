import { type INestApplication, type LoggerService } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import Kernel from '@onkernel/sdk';
import { sql, type Kysely } from 'kysely';
import { ClaudeSessions } from '@/adapter/outbound/claude/claude-sessions.js';
import { KernelClientFactory } from '@/adapter/outbound/kernel/kernel-client.js';
import type { Database } from '@/adapter/outbound/kysely/schema.js';
import { AppModule } from '@/app.module.js';
import {
  MODEL_SESSIONS,
  type ModelInput,
  type ModelSessions,
  type ModelSetup,
} from '@/application/port/outbound/model-session.port.js';
import { AccessKey } from '@/lib/access-key.js';
import { CreateUser } from '../../resources/script/create-user.js';
import { SettingsModule, type Settings } from '@/settings.js';
import { startTestDatabase } from './test-database.js';

export interface Question {
  id: string;
  kind: string;
  text: string;
  options: { id: string; label: string }[];
}

export interface ApiEvent {
  seq: number;
  type: string;
  payload: Record<string, unknown>;
}

export type Answer = { optionId: string; text?: string } | null;

class RecordingLogger implements LoggerService {
  public readonly lines: string[] = [];

  public log(message: unknown, ...rest: unknown[]): void {
    this.lines.push(`LOG ${String(message)} ${rest.map(String).join(' ')}`);
  }

  public error(message: unknown, ...rest: unknown[]): void {
    this.lines.push(`ERROR ${String(message)} ${rest.map(String).join(' ')}`);
  }

  public warn(message: unknown, ...rest: unknown[]): void {
    this.lines.push(`WARN ${String(message)} ${rest.map(String).join(' ')}`);
  }
}

export class RealWorld {
  public readonly sentToModel: string[] = [];
  public readonly toolCalls: string[] = [];
  public readonly logger = new RecordingLogger();

  private readonly stoppers: (() => Promise<void>)[] = [];
  private app: INestApplication | null = null;
  private baseUrl = '';
  private accessKey = '';
  private settings!: Settings;

  public db!: Kysely<Database>;
  public kernel!: Kernel;
  public userId = '';

  public async start(): Promise<void> {
    const database = await startTestDatabase();
    this.stoppers.push(database.stop);
    this.db = database.db;
    process.env.DATABASE_URL = database.url;
    this.settings = SettingsModule.read(process.env);
    this.kernel = KernelClientFactory.create(this.settings);
    this.accessKey = CreateUser.generateAccessKey(this.settings.appEnv);
    this.userId = await this.seedUser();
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(MODEL_SESSIONS)
      .useValue(this.recordingSessions())
      .compile();
    this.app = moduleRef.createNestApplication({ logger: this.logger });
    this.app.enableShutdownHooks();
    await this.app.listen(0, '127.0.0.1');
    this.baseUrl = await this.app.getUrl();
  }

  private async seedUser(): Promise<string> {
    const user = await this.db
      .insertInto('users')
      .values({ display_name: '테스트 사용자', access_key_hash: AccessKey.hash(this.accessKey), revoked_at: null })
      .returning('id')
      .executeTakeFirstOrThrow();
    return user.id;
  }

  private recordingSessions(): ModelSessions {
    const real = new ClaudeSessions(this.settings);
    return {
      open: (setup: ModelSetup) => {
        this.sentToModel.push(JSON.stringify(setup));
        const session = real.open(setup);
        return {
          next: async (input: ModelInput, signal: AbortSignal) => {
            this.sentToModel.push(JSON.stringify(input));
            const reply = await session.next(input, signal);
            if (reply.turn.kind === 'tool_call') {
              this.toolCalls.push(reply.turn.name);
            }
            return reply;
          },
        };
      },
    };
  }

  private async call<T>(method: string, path: string, body?: unknown): Promise<{ status: number; body: T }> {
    const response = await fetch(`${this.baseUrl}${path}`, {
      method,
      signal: AbortSignal.timeout(30_000),
      headers: { authorization: `Bearer ${this.accessKey}`, 'content-type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await response.text();
    return { status: response.status, body: (text ? JSON.parse(text) : null) as T };
  }

  public async newConversation(): Promise<string> {
    const created = await this.call<{ conversationId: string }>('POST', '/conversations', {});
    return created.body.conversationId;
  }

  public async send(conversationId: string, text: string): Promise<string> {
    const sent = await this.call<{ runId: string }>('POST', `/conversations/${conversationId}/messages`, {
      clientMessageId: crypto.randomUUID(),
      text,
    });
    if (sent.status !== 202) {
      throw new Error(`message refused: ${sent.status} ${JSON.stringify(sent.body)}`);
    }
    return sent.body.runId;
  }

  public async drive(
    conversationId: string,
    runId: string,
    decide: (question: Question, events: ApiEvent[]) => Promise<Answer>,
    limitMs = 600_000,
  ): Promise<ApiEvent[]> {
    const all: ApiEvent[] = [];
    const handled = new Set<string>();
    const deadline = Date.now() + limitMs;
    let after = 0;
    while (Date.now() < deadline) {
      const page = await this.call<{ events: ApiEvent[] }>(
        'GET',
        `/conversations/${conversationId}/events?after=${after}`,
      );
      for (const event of page.body.events) {
        after = event.seq;
        all.push(event);
        if (event.type === 'run_ended' && event.payload.runId === runId) {
          return all;
        }
        const question = event.type === 'question_asked' ? (event.payload.question as Question) : null;
        if (question && !handled.has(question.id)) {
          handled.add(question.id);
          await this.postAnswer(conversationId, question, await decide(question, all));
        }
      }
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
    const types = JSON.stringify(all.map((e) => e.type));
    throw new Error(`the run did not end in time; events: ${types}`);
  }

  private async postAnswer(conversationId: string, question: Question, answer: Answer): Promise<void> {
    if (answer === null) {
      return;
    }

    const posted = await this.call('POST', `/conversations/${conversationId}/questions/${question.id}/answer`, answer);
    if (posted.status !== 200) {
      throw new Error(`answer refused: ${posted.status} ${JSON.stringify(posted.body)}`);
    }
  }

  public async reportedTaskId(runId: string): Promise<string> {
    const deadline = Date.now() + 60_000;
    while (Date.now() < deadline) {
      const run = await this.db.selectFrom('runs').selectAll().where('id', '=', runId).executeTakeFirstOrThrow();
      if (run.reported_at !== null && run.kernel_task_id !== null) {
        return run.kernel_task_id;
      }
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
    throw new Error(`the run ${runId} was not reported to Kernel in time`);
  }

  public async reportTypes(taskId: string): Promise<string[]> {
    const types: string[] = [];
    for await (const report of this.kernel.reports.list({ task_id: taskId })) {
      types.push(report.type);
    }
    return types;
  }

  public async everythingStored(): Promise<string> {
    const tables = [
      'users',
      'conversations',
      'runs',
      'run_observations',
      'conversation_events',
      'questions',
      'confirmed_sites',
      'saved_logins',
    ];
    const dumps: string[] = [];
    for (const table of tables) {
      const result = await sql<{ row: unknown }>`select to_jsonb(t) as row from ${sql.table(table)} t`.execute(this.db);
      dumps.push(JSON.stringify(result.rows));
    }
    return dumps.join('\n');
  }

  public async leftOver(): Promise<{ browsers: string[]; vaults: string[]; profiles: string[] }> {
    const name = `user-${this.userId}`;
    const [browsers, vaults, profiles] = await Promise.all([
      RealWorld.idsNamed(name, this.kernel.browsers.list({ status: 'active' }), (browser) => browser.session_id),
      RealWorld.idsNamed(name, this.kernel.vaults.list(), (vault) => vault.id),
      RealWorld.idsNamed(name, this.kernel.profiles.list(), (profile) => profile.id),
    ]);
    return { browsers, vaults, profiles };
  }

  public async cleanUp(): Promise<void> {
    await this.tolerate(this.app?.close());
    if (this.userId) {
      const name = `user-${this.userId}`;
      await this.tolerate(this.kernel.browsers.deleteByID(name));
      await this.tolerate(this.kernel.vaults.delete(name));
      await this.tolerate(this.kernel.profiles.delete(name));
    }
    for (const stop of this.stoppers) {
      await this.tolerate(stop());
    }
  }

  private async tolerate(call: Promise<unknown> | undefined): Promise<void> {
    try {
      await call;
    } catch (error) {
      if (!(error instanceof Kernel.NotFoundError)) {
        process.stderr.write(`cleanup call failed: ${error instanceof Error ? error.message : 'unknown'}\n`);
      }
    }
  }

  private static async idsNamed<T extends { name?: string | null }>(
    name: string,
    items: AsyncIterable<T>,
    idOf: (item: T) => string,
  ): Promise<string[]> {
    const ids: string[] = [];
    for await (const item of items) {
      if (item.name === name) {
        ids.push(idOf(item));
      }
    }
    return ids;
  }
}
