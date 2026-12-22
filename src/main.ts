import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module.js';
import { SETTINGS, type Settings } from './settings.js';

async function bootstrap(): Promise<void> {
  const app = await NestFactory.create(AppModule);
  app.enableShutdownHooks();

  const stopLimitMs = 15_000;
  for (const signal of ['SIGTERM', 'SIGINT']) {
    process.once(signal, () => setTimeout(() => process.exit(1), stopLimitMs).unref());
  }
  const settings = app.get<Settings>(SETTINGS);
  await app.listen(settings.port, settings.host);
}
await bootstrap();
