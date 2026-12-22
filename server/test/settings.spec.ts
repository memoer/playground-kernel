import { SettingsModule } from '@/settings.js';

const full = {
  APP_ENV: 'staging',
  DATABASE_URL: 'postgres://user:secret-pw@localhost:5432/db',
  KERNEL_API_KEY: 'kernel-secret-key',
  KERNEL_PROJECT_ID: 'proj_1',
  PORT: '4000',
  HOST: '0.0.0.0',
  ANTHROPIC_API_KEY: 'sk-ant-secret',
  CORS_ORIGINS: 'https://chat.example.com, http://localhost:9000',
};

function failureOf(env: Record<string, string | undefined>): string {
  try {
    SettingsModule.read(env);
  } catch (error) {
    return (error as Error).message;
  }
  throw new Error('SettingsModule.read did not throw');
}

describe('SettingsModule.read', () => {
  it('[when]:a full environment is given, [then]:returns every setting typed', () => {
    expect(SettingsModule.read(full)).toEqual({
      appEnv: 'staging',
      databaseUrl: full.DATABASE_URL,
      kernelApiKey: full.KERNEL_API_KEY,
      kernelProjectId: 'proj_1',
      port: 4000,
      host: '0.0.0.0',
      anthropicApiKey: 'sk-ant-secret',
      corsOrigins: ['https://chat.example.com', 'http://localhost:9000'],
    });
  });

  it('[when]:the settings are read, [then]:the object is frozen', () => {
    const settings = SettingsModule.read(full);

    expect(Object.isFrozen(settings)).toBe(true);
  });

  it('[when]:optional settings are absent, [then]:applies the defaults and no Anthropic key', () => {
    const { PORT: _p, HOST: _h, ANTHROPIC_API_KEY: _a, CORS_ORIGINS: _c, ...minimal } = full;

    const settings = SettingsModule.read(minimal);

    expect(settings.port).toBe(3000);
    expect(settings.host).toBe('127.0.0.1');
    expect(settings.anthropicApiKey).toBeUndefined();
    expect(settings.corsOrigins).toEqual([
      'http://127.0.0.1:5173',
      'http://localhost:5173',
      'http://127.0.0.1:8080',
      'http://localhost:8080',
    ]);
  });

  it.each(['*', 'localhost:5173', 'http://localhost:5173/path', 'https://a.example,ftp://b'])(
    '[when]:CORS_ORIGINS is "%s", [then]:fails naming CORS_ORIGINS',
    (origins) => {
      expect(failureOf({ ...full, CORS_ORIGINS: origins })).toContain('CORS_ORIGINS');
    },
  );

  it.each(['APP_ENV', 'DATABASE_URL', 'KERNEL_API_KEY', 'KERNEL_PROJECT_ID'])(
    '[when]:%s is missing, [then]:fails naming it',
    (name) => {
      const env: Record<string, string | undefined> = { ...full };
      delete env[name];

      expect(failureOf(env)).toContain(name);
    },
  );

  it.each(['APP_ENV', 'DATABASE_URL', 'KERNEL_API_KEY', 'KERNEL_PROJECT_ID'])(
    '[when]:%s is empty, [then]:fails naming it',
    (name) => {
      expect(failureOf({ ...full, [name]: '' })).toContain(name);
    },
  );

  it('[when]:APP_ENV is unknown, [then]:fails naming it without the value', () => {
    const message = failureOf({ ...full, APP_ENV: 'qa-secret' });

    expect(message).toContain('APP_ENV');
    expect(message).not.toContain('qa-secret');
  });

  it('[when]:PORT is empty, [then]:fails naming PORT', () => {
    expect(failureOf({ ...full, PORT: '' })).toContain('PORT');
  });

  it.each(['abc', '0', '70000', '30.5'])('[when]:PORT is "%s", [then]:fails naming PORT without the value', (port) => {
    const message = failureOf({ ...full, PORT: port });

    expect(message).toContain('PORT');
    expect(message).not.toContain(port);
  });

  it.each(['secret-pw', 'sk-ant-secret', 'kernel-secret-key'])(
    '[when]:the failure is printed, [then]:the secret %s does not appear',
    (secret) => {
      const message = failureOf({ ...full, APP_ENV: 'x', PORT: 'abc', KERNEL_API_KEY: '' });

      expect(message).not.toContain(secret);
    },
  );
});
