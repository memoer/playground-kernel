import { Global, Inject, Injectable, Module } from '@nestjs/common';
import type { DynamicModule, FactoryProvider, OnApplicationShutdown } from '@nestjs/common';
import { Kysely, PostgresDialect } from 'kysely';
import pg from 'pg';
import type { Database } from './schema.js';

export const DATABASE = Symbol('DATABASE');

@Injectable()
class DatabaseShutdown implements OnApplicationShutdown {
  public constructor(@Inject(DATABASE) private readonly db: Kysely<Database>) {}

  public async onApplicationShutdown(): Promise<void> {
    await this.db.destroy();
  }
}

export interface DatabaseModuleOptions {
  inject?: FactoryProvider['inject'];
  useFactory: (...args: never[]) => string;
}

@Global()
@Module({})
export class DatabaseModule {
  public static createDatabase(connectionString: string): Kysely<Database> {
    return new Kysely<Database>({
      dialect: new PostgresDialect({
        pool: new pg.Pool({
          connectionString,
          max: 10,
          connectionTimeoutMillis: 5_000,
          statement_timeout: 10_000,
        }),
      }),
    });
  }

  public static forRoot(options: DatabaseModuleOptions): DynamicModule {
    return {
      module: DatabaseModule,
      providers: [
        {
          provide: DATABASE,
          inject: options.inject ?? [],
          useFactory: (...args: never[]) => DatabaseModule.createDatabase(options.useFactory(...args)),
        },
        DatabaseShutdown,
      ],
      exports: [DATABASE],
    };
  }
}
