import { AgentTextAdapter } from '@/adapter/outbound/repository/agent-text.adapter.js';
import { AgentTextBook } from '@/application/service/agent/agent-text-book.js';
import type { AgentTexts } from '@/application/service/agent/agent-texts.js';
import { startTestDatabase } from './test-database.js';

export async function loadSeededTexts(): Promise<AgentTexts> {
  const { db, stop } = await startTestDatabase();
  try {
    return await new AgentTextBook(new AgentTextAdapter(db)).load();
  } finally {
    await stop();
  }
}

export const unusedTexts = {} as AgentTexts;
