import { RealWorld, type ApiEvent } from '../__support__/real-world.js';

describe('a real greeting', () => {
  const world = new RealWorld();
  let events: ApiEvent[];

  beforeAll(async () => {
    await world.start();
    const conversationId = await world.newConversation();
    const runId = await world.send(conversationId, '안녕하세요?');
    events = await world.drive(conversationId, runId, () => Promise.resolve({ optionId: 'text', text: '아무거나요' }));
  }, 300_000);

  afterAll(async () => {
    await world.cleanUp();
    expect(await world.leftOver()).toEqual({ browsers: [], vaults: [], profiles: [] });
  }, 180_000);

  it('[when]:a user only greets, [then]:the run completes with an answer', () => {
    const ended = events.find((event) => event.type === 'run_ended');

    expect(ended?.payload.status).toBe('completed');
    expect(String(ended?.payload.answer).trim()).not.toBe('');
  });

  it('[when]:a user only greets, [then]:the agent asks no question', () => {
    expect(events.filter((event) => event.type === 'question_asked')).toEqual([]);
  });
});
