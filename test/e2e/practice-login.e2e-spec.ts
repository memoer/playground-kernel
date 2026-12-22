import type Kernel from '@onkernel/sdk';
import { RealWorld, type Answer, type ApiEvent, type Question } from '../__support__/real-world.js';

const loginHost = 'the-internet.herokuapp.com';

function versionOf(item: Kernel.Vaults.VaultItem): number {
  return (item as Extract<Kernel.Vaults.VaultItem, { type: 'credential' }>).version;
}

describe('a real login on the practice site', () => {
  const world = new RealWorld();

  beforeAll(async () => {
    await world.start();
  }, 180_000);

  afterAll(async () => {
    await world.cleanUp();
    expect(await world.leftOver()).toEqual({ browsers: [], vaults: [], profiles: [] });
  }, 180_000);

  async function writeLogin(password: string): Promise<{ before: number; after: number }> {
    const practiceUser = 'tomsmith';
    const idOrName = `user-${world.userId}`;
    const key = `login.${loginHost}`;
    const item = await world.kernel.vaults.items.retrieve(key, { id_or_name: idOrName });
    const updated = await world.kernel.vaults.items.update(key, {
      id_or_name: idOrName,
      type: 'credential',
      version: versionOf(item),
      spec: {
        fields: { username: { value: practiceUser }, password: { value: password } },
      },
    });
    return { before: versionOf(item), after: versionOf(updated) };
  }

  it('[when]:a user logs in over HTTP, keeps the login and loses the profile, [then]:the login is used again without a card', async () => {
    const practicePassword = 'SuperSecretPassword!';
    const wrongPassword = 'not-the-password-123';
    const fillQuestions: Question[] = [];
    const decide = async (question: Question): Promise<Answer> => {
      switch (question.kind) {
        case 'confirm_site':
          return { optionId: 'yes' };
        case 'approve_action':
          return { optionId: 'approve' };
        case 'login_method':
          return { optionId: 'password' };
        case 'save_login':
          return { optionId: 'keep' };
        case 'fill_login':
          fillQuestions.push(question);
          await writeLogin(fillQuestions.length === 1 ? wrongPassword : practicePassword);
          return null;
        default:
          return { optionId: question.options[0]?.id ?? 'cancel' };
      }
    };

    const conversationId = await world.newConversation();
    const runId = await world.send(
      conversationId,
      `https://${loginHost}/login 사이트에 로그인해서, 로그인 뒤 화면에 나온 안내 문구를 그대로 알려 주세요.`,
    );
    const events: ApiEvent[] = await world.drive(conversationId, runId, decide);
    const ended = events.find((event) => event.type === 'run_ended');

    expect(fillQuestions.length).toBeGreaterThanOrEqual(1);
    expect(ended?.payload.status).toBe('completed');
    expect(String(ended?.payload.answer)).toMatch(/secure area/i);
    const kept = await world.db.selectFrom('saved_logins').selectAll().execute();
    expect(kept.map((row) => row.status)).toEqual(['kept']);

    const stored = await world.everythingStored();
    expect(JSON.stringify(events)).not.toContain(wrongPassword);
    expect(stored).not.toContain(wrongPassword);
    expect(world.sentToModel.join('\n')).not.toContain(wrongPassword);
    expect(world.logger.lines.join('\n')).not.toContain(wrongPassword);
    const savedLogins = JSON.stringify(await world.db.selectFrom('saved_logins').selectAll().execute());
    expect(savedLogins).not.toContain(practicePassword);
    expect(world.logger.lines.join('\n')).not.toContain(practicePassword);

    const taskId = await world.reportedTaskId(runId);
    const reports = await world.reportTypes(taskId);
    expect(reports.filter((type) => type === 'task.result')).toHaveLength(1);
    const browser = await world.kernel.browsers.retrieve(`user-${world.userId}`);
    expect(browser.telemetry).toBeTruthy();

    await world.kernel.browsers.deleteByID(`user-${world.userId}`);
    await world.kernel.profiles.delete(`user-${world.userId}`);

    const cardsAfter: string[] = [];
    const secondConversation = await world.newConversation();
    const secondRun = await world.send(
      secondConversation,
      `https://${loginHost}/login 에 다시 로그인해서, 로그인 뒤 화면에 나온 안내 문구를 알려 주세요.`,
    );
    const second = await world.drive(secondConversation, secondRun, async (question) => {
      cardsAfter.push(question.kind);
      return decide(question);
    });
    const secondEnded = second.find((event) => event.type === 'run_ended');
    expect(cardsAfter).not.toContain('fill_login');
    expect(String(secondEnded?.payload.answer)).toMatch(/secure area/i);
    expect(world.sentToModel.join('\n')).not.toContain(wrongPassword);

    const itemKey = `login.${loginHost}`;
    const idOrName = `user-${world.userId}`;
    const heldItem = await world.kernel.vaults.items.retrieve(itemKey, { id_or_name: idOrName });
    await world.kernel.vaults.items.update(itemKey, {
      id_or_name: idOrName,
      type: 'credential',
      version: versionOf(heldItem),
      spec: { fields: { password: { value: wrongPassword } } },
    });
    await world.kernel.browsers.deleteByID(idOrName);
    await world.kernel.profiles.delete(idOrName);

    const thirdQuestions: string[] = [];
    let reopened: { atQuestion: number; afterWrite: number } | null = null;
    const thirdConversation = await world.newConversation();
    const thirdRun = await world.send(
      thirdConversation,
      `https://${loginHost}/login 에 로그인해서, 로그인 뒤 화면에 나온 제목을 알려 주세요.`,
    );
    const third = await world.drive(thirdConversation, thirdRun, async (question) => {
      thirdQuestions.push(question.kind);
      if (question.kind !== 'fill_login') {
        return decide(question);
      }
      const atQuestion = await world.kernel.vaults.items.retrieve(itemKey, { id_or_name: idOrName });
      const written = await writeLogin(practicePassword);
      reopened = { atQuestion: versionOf(atQuestion), afterWrite: written.after };
      return null;
    });
    const thirdEnded = third.find((event) => event.type === 'run_ended');
    expect(thirdQuestions).toContain('fill_login');
    expect(reopened).not.toBeNull();
    expect(reopened!.afterWrite).toBeGreaterThan(reopened!.atQuestion);
    expect(String(thirdEnded?.payload.answer)).toMatch(/secure area/i);
    expect(world.sentToModel.join('\n')).not.toContain(wrongPassword);
  }, 900_000);

  it('[when]:a second active browser of one name is made, [then]:Kernel refuses it', async () => {
    const name = `user-${world.userId}-lock`;
    await world.kernel.browsers.create({ name });
    try {
      await expect(world.kernel.browsers.create({ name })).rejects.toMatchObject({ status: 409 });
    } finally {
      await world.kernel.browsers.deleteByID(name);
    }
  }, 60_000);
});
