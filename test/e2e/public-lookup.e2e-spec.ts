import { RealWorld } from '../__support__/real-world.js';

describe('a real public lookup', () => {
  const world = new RealWorld();

  beforeAll(async () => {
    await world.start();
  }, 180_000);

  afterAll(async () => {
    await world.cleanUp();
  }, 180_000);

  it('[when]:a user asks for a price on books.toscrape.com, [then]:the answer holds the price the page shows', async () => {
    const started = Date.now();
    const conversationId = await world.newConversation();
    const runId = await world.send(
      conversationId,
      'https://books.toscrape.com 에서 "A Light in the Attic" 책의 가격이 얼마인지 알려 주세요.',
    );
    const asked: string[] = [];
    const events = await world.drive(conversationId, runId, async (question) => {
      asked.push(question.kind);
      return { optionId: question.options[0]?.id ?? 'cancel' };
    });
    const ended = events.find((event) => event.type === 'run_ended');
    process.stdout.write(
      `E2E lookup: ${Math.round((Date.now() - started) / 1000)}s, tools=${world.toolCalls.length} [${world.toolCalls.join(',')}], questions=${JSON.stringify(asked)}, ended=${JSON.stringify(ended?.payload)}\n`,
    );
    expect(ended?.payload.status).toBe('completed');
    expect(String(ended?.payload.answer)).toContain('51.77');

    const runRow = await world.db.selectFrom('runs').selectAll().where('id', '=', runId).executeTakeFirstOrThrow();
    expect(runRow.kernel_task_id).not.toBeNull();
    const reports: string[] = [];
    for await (const report of world.kernel.reports.list({ task_id: runRow.kernel_task_id as string })) {
      reports.push(report.type);
    }
    expect(reports.filter((type) => type === 'task.result')).toHaveLength(1);
    const browser = await world.kernel.browsers.retrieve(`user-${world.userId}`);
    expect(browser.telemetry).toBeTruthy();
  }, 600_000);

  it('[when]:the spec has finished, [then]:Kernel lists nothing of the test user', async () => {
    await world.cleanUp();
    expect(await world.leftOver()).toEqual({ browsers: [], vaults: [], profiles: [] });
  }, 180_000);
});
