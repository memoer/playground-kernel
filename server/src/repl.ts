import { repl } from '@nestjs/core';
import { AppModule } from './app.module.js';

await repl(AppModule);
