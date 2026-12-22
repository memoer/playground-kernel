import { Global, Module } from '@nestjs/common';
import { z } from 'zod';

export interface Settings {
  readonly appEnv: 'staging' | 'production';
  readonly databaseUrl: string;
  readonly kernelApiKey: string;
  readonly kernelProjectId: string;
  readonly port: number;
  readonly host: string;
  readonly anthropicApiKey: string | undefined;
}

export const SETTINGS = Symbol('SETTINGS');

@Global()
@Module({
  providers: [{ provide: SETTINGS, useFactory: () => SettingsModule.read(process.env) }],
  exports: [SETTINGS],
})
export class SettingsModule {
  public static read(env: Record<string, string | undefined>): Settings {
    const required = z.string().min(1);
    const envSchema = z.object({
      APP_ENV: z.enum(['staging', 'production']),
      DATABASE_URL: required,
      KERNEL_API_KEY: required,
      KERNEL_PROJECT_ID: required,
      PORT: z.string().regex(/^\d+$/).transform(Number).pipe(z.number().int().min(1).max(65535)).default(3000),
      HOST: required.default('127.0.0.1'),
      ANTHROPIC_API_KEY: z.string().optional(),
    });
    const parsed = envSchema.safeParse(env);
    if (!parsed.success) {
      const names = [...new Set(parsed.error.issues.map((issue) => String(issue.path[0])))];
      throw new Error(`Invalid environment settings: ${names.join(', ')}`);
    }
    const value = parsed.data;
    return Object.freeze({
      appEnv: value.APP_ENV,
      databaseUrl: value.DATABASE_URL,
      kernelApiKey: value.KERNEL_API_KEY,
      kernelProjectId: value.KERNEL_PROJECT_ID,
      port: value.PORT,
      host: value.HOST,
      anthropicApiKey: value.ANTHROPIC_API_KEY || undefined,
    });
  }
}
