import { RealWorld, type ApiEvent } from '../__support__/real-world.js';

describe('a real public lookup', () => {
  const world = new RealWorld();
  let runId: string;
  let events: ApiEvent[];

  beforeAll(async () => {
    await world.start();
    const conversationId = await world.newConversation();
    runId = await world.send(
      conversationId,
      'https://books.toscrape.com 에서 "A Light in the Attic" 책의 가격이 얼마인지 알려 주세요.',
    );
    events = await world.drive(conversationId, runId, (question) =>
      Promise.resolve({ optionId: question.options[0]?.id ?? 'cancel' }),
    );
  }, 780_000);

  afterAll(async () => {
    await world.cleanUp();
    expect(await world.leftOver()).toEqual({ browsers: [], vaults: [], profiles: [] });
  }, 180_000);

  it('[when]:a user asks for a price on books.toscrape.com, [then]:the answer holds the price the page shows', () => {
    const ended = events.find((event) => event.type === 'run_ended');

    expect(ended?.payload.status).toBe('completed');
    expect(String(ended?.payload.answer)).toContain('51.77');
  });

  it('[when]:the lookup run has ended, [then]:Kernel holds exactly one task result report', async () => {
    const taskId = await world.reportedTaskId(runId);

    const reports = await world.reportTypes(taskId);

    expect(reports.filter((type) => type === 'task.result')).toHaveLength(1);
  }, 60_000);

  it('[when]:the lookup run has ended, [then]:the browser of the user carries telemetry', async () => {
    const browser = await world.kernel.browsers.retrieve(`user-${world.userId}`);

    expect(browser.telemetry).toBeTruthy();
  }, 60_000);
});
