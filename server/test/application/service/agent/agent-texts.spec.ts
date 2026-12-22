import { sql, type Kysely } from 'kysely';
import type { Database } from '@/adapter/outbound/kysely/schema.js';
import { AgentTextAdapter } from '@/adapter/outbound/repository/agent-text.adapter.js';
import type { AgentTextData, AgentTextPort } from '@/application/port/outbound/agent-text.port.js';
import { AgentTextBook, type SentenceKey } from '@/application/service/agent/agent-texts.js';
import { startTestDatabase } from '../../../__support__/test-database.js';

const values: Record<string, string> = {
  step: 'S',
  host: 'H',
  element: 'E',
  action: 'A',
  message: 'M',
  name: 'N',
  site: 'T',
  method: 'D',
  text: 'X',
  x: '1',
  y: '2',
  url: 'U',
  request: 'R',
  target: 'G',
};

describe('AgentTextBook', () => {
  let db: Kysely<Database>;
  let stop: () => Promise<void>;
  let seeded: AgentTextData;

  beforeAll(async () => {
    ({ db, stop } = await startTestDatabase());
    seeded = await new AgentTextAdapter(db).findAll();
  }, 90_000);

  afterAll(async () => {
    await stop();
  });

  describe('the seeded database', () => {
    const sentenceKeys: SentenceKey[] = [
      'failure.kernel_unavailable',
      'failure.browser_limit',
      'failure.model_unavailable',
      'failure.model_rejected',
      'failure.model_refused',
      'failure.turn_limit',
      'failure.time_limit',
      'failure.context_limit',
      'failure.question_expired',
      'failure.server_restarted',
      'failure.internal_error',
      'failure.cancelled',
      'failure.last_step',
      'question.approve_action',
      'action.click',
      'action.type',
      'action.type_enter',
      'action.click_at',
      'action.click_at_type',
      'action.drag',
      'action.open_url',
      'action.log_in',
      'element.unnamed',
      'action.press_at',
      'action.press_at_type',
      'action.drag_element',
      'element.described',
      'question.approve_dialog',
      'question.confirm_site',
      'question.confirm_login_host',
      'question.login_method',
      'question.fill_login',
      'question.save_login',
      'question.live_view_login',
      'question.live_view_request',
      'notice.login_remembered',
      'notice.vault_full',
      'reminder.finish_now',
      'option.approve',
      'option.reject',
      'option.yes',
      'option.no',
      'option.password',
      'option.forgot',
      'option.cancel',
      'option.submitted',
      'option.another_way',
      'option.keep',
      'option.discard',
      'option.done',
      'option.retry',
      'option.text',
    ];

    it.each(sentenceKeys)('[when]:%s is said, [then]:it is not blank and has no placeholder left', async (key) => {
      const texts = await new AgentTextBook(new AgentTextAdapter(db)).load();

      const said = texts.say(key, values);

      expect(said).not.toBe('');
      expect(said).not.toMatch(/\{\w+\}/);
    });

    const toolNames = [
      'find_site',
      'confirm_site',
      'open_url',
      'read_page',
      'look',
      'click',
      'type',
      'click_at',
      'drag',
      'scroll',
      'log_in',
      'confirm_login',
      'ask_user',
      'show_screen',
      'hand_over',
      'finish',
    ];

    it('[when]:the seeded database is loaded, [then]:the prompt, the three levels and every tool are there', async () => {
      const texts = await new AgentTextBook(new AgentTextAdapter(db)).load();

      expect(texts.system).toContain('<user_request>');
      const levels = ['ask_every_time', 'ask_before_changes', 'allow_all'].map((l) => texts.level(l as never));
      expect(new Set(levels).size).toBe(3);
      expect(texts.tools().map((tool) => tool.name)).toEqual(toolNames);
    });

    it('[when]:the seeded database is loaded, [then]:the prompt keeps its old rules and ends with the small-talk rule', async () => {
      const texts = await new AgentTextBook(new AgentTextAdapter(db)).load();

      expect(texts.system).toContain('사이트 고르기');
      expect(texts.system).toContain('끝내기');
      expect(texts.system).toContain('인사나 고맙다는 말');
      expect(texts.system).toContain('ask_user 로 무엇을 원하는지 묻지 않습니다');
      expect(texts.system.indexOf('인사나 고맙다는 말')).toBeGreaterThan(texts.system.indexOf('끝내기'));
    });

    it('[when]:the seeded database is loaded, [then]:ask_user is not for greetings and finish also answers small talk', async () => {
      const texts = await new AgentTextBook(new AgentTextAdapter(db)).load();
      const description = (name: string): string | undefined =>
        texts.tools().find((tool) => tool.name === name)?.description;

      expect(description('ask_user')).toContain('인사에 답하거나 무엇을 원하는지 묻는 데 쓰지 않는다');
      expect(description('finish')).toContain('웹에서 할 일이 없는 메시지에 답할 때도');
    });

    it.each([
      ['prompt.system', 2],
      ['prompt.level.ask_before_changes', 3],
      ['tool.ask_user', 2],
      ['tool.finish', 2],
    ])('[when]:the seeded database is loaded, [then]:%s has its newest version at %i', async (key, version) => {
      const { rows } = await sql<{
        version: number;
      }>`SELECT max(version) AS version FROM agent_texts WHERE key = ${key}`.execute(db);

      expect(rows[0]?.version).toBe(version);
    });

    it('[when]:the ask_before_changes level is read, [then]:a position click follows the same rule as a ref click', async () => {
      const texts = await new AgentTextBook(new AgentTextAdapter(db)).load();

      const level = texts.level('ask_before_changes');

      expect(level).toBe(
        '사이트의 데이터를 바꾸는 동작(effect 가 change)과, 이름이나 주소에 삭제나 결제처럼 바꾸는 말이 있는 버튼은 코드가 사용자에게 먼저 묻습니다. 거절하면 USER_REJECTED 가 옵니다. 그 밖의 버튼은 ref 로 누르든 화면 좌표로 누르든 묻지 않고 누르고, 사이트가 띄우는 확인 창도 묻지 않고 수락합니다. 그래서 "확인"처럼 이름에 드러나지 않아도 누르면 데이터가 바뀌는 버튼은 effect 를 change 로 적습니다. read 로 적은 동작에 질문이 와도 정상이며 피해 가지 않습니다.',
      );
    });

    it.each(toolNames)(
      '[when]:the %s tool is loaded, [then]:its description is longer than 20 characters',
      async (name) => {
        const texts = await new AgentTextBook(new AgentTextAdapter(db)).load();

        const description = texts.tools().find((tool) => tool.name === name)?.description;

        expect(description?.length).toBeGreaterThan(20);
      },
    );

    it.each([
      ['question.confirm_site', '제가 찾은 사이트는 N(H)예요. 이게 맞나요?'],
      ['option.retry', '한 번 더 시도하기'],
      ['option.forgot', '기억이 안 나요'],
      ['notice.login_remembered', '로그인 상태를 기억해 둘게요. 언제든 지울 수 있어요.'],
      ['question.live_view_login', 'D 로그인을 직접 해 주세요.'],
      ['reminder.finish_now', '지금까지 확인한 내용으로 finish 를 불러라'],
      ['action.press_at', "'E' 부분을 누르려고 해요."],
      ['action.press_at_type', "'E' 부분을 누르고 'X'라고 입력하려고 해요."],
      ['action.drag_element', "'E' 부분을 끌어다 놓으려고 해요."],
      ['element.described', 'G(화면에서 보이는 모습)'],
    ] as [SentenceKey, string][])(
      '[when]:%s is said, [then]:it reads as the contract fixes it',
      async (key, wording) => {
        const texts = await new AgentTextBook(new AgentTextAdapter(db)).load();

        expect(texts.say(key, values)).toBe(wording);
      },
    );

    it('[when]:the seeded words are loaded, [then]:every list of the permission rules is there', async () => {
      const { words } = await new AgentTextBook(new AgentTextAdapter(db)).load();

      expect(words.change).toEqual(expect.arrayContaining(['삭제', '적용', 'delete', 'confirm']));
      expect(words.readEnding).toEqual(expect.arrayContaining(['내역', '통계', 'history', 'details']));
      expect([...words.owner].sort()).toEqual(['매출', '매장', '사장님', '셀러', '입점', '정산', '판매자'].sort());
    });
  });

  describe('versions', () => {
    afterEach(async () => {
      await sql`DELETE FROM agent_texts WHERE version > 1`.execute(db);
    });

    it('[when]:a new version is inserted, [then]:a snapshot already loaded keeps the old text and the next load uses the new one', async () => {
      const book = new AgentTextBook(new AgentTextAdapter(db));
      const before = await book.load();

      await sql`INSERT INTO agent_texts (key, version, content) VALUES ('option.retry', 2, '다시 해 볼게요')`.execute(
        db,
      );

      const after = await book.load();

      expect(before.say('option.retry')).toBe('한 번 더 시도하기');
      expect(after.say('option.retry')).toBe('다시 해 볼게요');
    });

    it('[when]:the old text is inserted again as a newer version, [then]:it is the one in use', async () => {
      await sql`INSERT INTO agent_texts (key, version, content) VALUES
        ('option.retry', 2, '다시 해 볼게요'), ('option.retry', 3, '한 번 더 시도하기')`.execute(db);
      const book = new AgentTextBook(new AgentTextAdapter(db));

      const texts = await book.load();

      expect(texts.say('option.retry')).toBe('한 번 더 시도하기');
    });

    it.each([
      ['blank', "('option.retry', 2, '  ')"],
      ['not positive', "('option.retry', 0, 'x')"],
    ])('[when]:a text is %s, [then]:the table refuses it', async (_case, row) => {
      const insert = sql`INSERT INTO agent_texts (key, version, content) VALUES ${sql.raw(row)}`;

      await expect(insert.execute(db)).rejects.toThrow(/check constraint/);
    });
  });

  const portOf = (data: AgentTextData): AgentTextPort => ({ findAll: () => Promise.resolve(data) });
  const replaced = (key: string, content: string): AgentTextData => ({
    ...seeded,
    texts: seeded.texts.map((row) => (row.key === key ? { key, content } : row)),
  });

  describe('the check at load', () => {
    const without = (key: string): AgentTextData => ({
      ...seeded,
      texts: seeded.texts.filter((row) => row.key !== key),
    });

    it('[when]:a text key is missing, [then]:the error names the key', async () => {
      const port = portOf(without('tool.drag'));

      await expect(new AgentTextBook(port).load()).rejects.toThrow(/tool\.drag/);
    });

    it('[when]:the system prompt is missing, [then]:the error names it', async () => {
      const port = portOf(without('prompt.system'));

      await expect(new AgentTextBook(port).load()).rejects.toThrow(/prompt\.system/);
    });

    it('[when]:a sentence lost its placeholder, [then]:the error names the key and the placeholder', async () => {
      const data = replaced('question.confirm_site', '제가 찾은 사이트는 {name}예요. 이게 맞나요?');

      const book = new AgentTextBook(portOf(data));

      await expect(book.load()).rejects.toThrow(/question\.confirm_site.*\{host\}/);
    });

    it.each(['change', 'owner'] as const)(
      '[when]:the %s word list is empty, [then]:the error names it',
      async (kind) => {
        const data = { ...seeded, words: seeded.words.filter((row) => row.kind !== kind) };

        const book = new AgentTextBook(portOf(data));

        await expect(book.load()).rejects.toThrow(new RegExp(`word list.*${kind}`));
      },
    );

    it('[when]:several things are wrong, [then]:one error names them all', async () => {
      const data = { texts: without('tool.drag').texts.filter((row) => row.key !== 'option.yes'), words: [] };

      const book = new AgentTextBook(portOf(data));

      await expect(book.load()).rejects.toThrow(/tool\.drag.*option\.yes.*change/s);
    });
  });

  describe('say', () => {
    it('[when]:a value looks like a placeholder, [then]:it is left as written', async () => {
      const texts = await new AgentTextBook(new AgentTextAdapter(db)).load();

      expect(texts.say('question.confirm_site', { name: '{host}', host: '{name}' })).toBe(
        '제가 찾은 사이트는 {host}({name})예요. 이게 맞나요?',
      );
    });

    it('[when]:a value is missing, [then]:the error names the key and the placeholder', async () => {
      const texts = await new AgentTextBook(new AgentTextAdapter(db)).load();

      expect(() => texts.say('question.confirm_site', { name: 'N' })).toThrow(/question\.confirm_site.*\{host\}/);
    });

    it('[when]:a text holds braces that are no placeholder of its key, [then]:they stay', async () => {
      const data = replaced('option.yes', '네 {예}');
      const texts = await new AgentTextBook(portOf(data)).load();

      expect(texts.say('option.yes')).toBe('네 {예}');
    });
  });

  describe('the snapshot', () => {
    it('[when]:the words of a snapshot are changed, [then]:the change is refused', async () => {
      const { words } = await new AgentTextBook(new AgentTextAdapter(db)).load();

      expect(() => (words.change as string[]).push('x')).toThrow();
    });
  });
});
