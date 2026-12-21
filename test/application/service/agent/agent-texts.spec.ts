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

  const portOf = (data: AgentTextData): AgentTextPort => ({ findAll: () => Promise.resolve(data) });
  const without = (key: string): AgentTextData => ({ ...seeded, texts: seeded.texts.filter((row) => row.key !== key) });
  const replaced = (key: string, content: string): AgentTextData => ({
    ...seeded,
    texts: seeded.texts.map((row) => (row.key === key ? { key, content } : row)),
  });

  describe('the seeded database', () => {
    it('[when]:the seeded database is loaded, [then]:every sentence of the contract is said with its placeholders filled', async () => {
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

      const texts = await new AgentTextBook(new AgentTextAdapter(db)).load();

      for (const key of sentenceKeys) {
        const said = texts.say(key, values);
        expect(said, key).not.toBe('');
        expect(said, key).not.toMatch(/\{\w+\}/);
      }
    });

    it('[when]:the seeded database is loaded, [then]:the prompt, the three levels and every tool are there', async () => {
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

      const texts = await new AgentTextBook(new AgentTextAdapter(db)).load();

      expect(texts.system).toContain('<user_request>');
      expect(
        new Set(['ask_every_time', 'ask_before_changes', 'allow_all'].map((l) => texts.level(l as never))).size,
      ).toBe(3);
      expect(texts.tools().map((tool) => tool.name)).toEqual(toolNames);
      for (const tool of texts.tools()) {
        expect(tool.description.length).toBeGreaterThan(20);
      }
    });

    it.each([
      ['question.confirm_site', '제가 찾은 사이트는 N(H)예요. 이게 맞나요?'],
      ['option.retry', '한 번 더 시도하기'],
      ['option.forgot', '기억이 안 나요'],
      ['notice.login_remembered', '로그인 상태를 기억해 둘게요. 언제든 지울 수 있어요.'],
      ['question.live_view_login', 'D 로그인을 직접 해 주세요.'],
      ['reminder.finish_now', '지금까지 확인한 내용으로 finish 를 불러라'],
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
      expect(words.read).toEqual(expect.arrayContaining(['조회', '로그인', 'search', 'login']));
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

      expect(before.say('option.retry')).toBe('한 번 더 시도하기');
      expect((await book.load()).say('option.retry')).toBe('다시 해 볼게요');
    });

    it('[when]:the old text is inserted again as a newer version, [then]:it is the one in use', async () => {
      const book = new AgentTextBook(new AgentTextAdapter(db));
      await sql`INSERT INTO agent_texts (key, version, content) VALUES
        ('option.retry', 2, '다시 해 볼게요'), ('option.retry', 3, '한 번 더 시도하기')`.execute(db);

      expect((await book.load()).say('option.retry')).toBe('한 번 더 시도하기');
    });

    it('[when]:a text is blank or its version is not positive, [then]:the table refuses it', async () => {
      await expect(
        sql`INSERT INTO agent_texts (key, version, content) VALUES ('option.retry', 2, '  ')`.execute(db),
      ).rejects.toThrow(/check constraint/);
      await expect(
        sql`INSERT INTO agent_texts (key, version, content) VALUES ('option.retry', 0, 'x')`.execute(db),
      ).rejects.toThrow(/check constraint/);
    });
  });

  describe('the check at load', () => {
    it('[when]:a text key is missing, [then]:the error names the key', async () => {
      await expect(new AgentTextBook(portOf(without('tool.drag'))).load()).rejects.toThrow(/tool\.drag/);
    });

    it('[when]:the system prompt is missing, [then]:the error names it', async () => {
      await expect(new AgentTextBook(portOf(without('prompt.system'))).load()).rejects.toThrow(/prompt\.system/);
    });

    it('[when]:a sentence lost its placeholder, [then]:the error names the key and the placeholder', async () => {
      const data = replaced('question.confirm_site', '제가 찾은 사이트는 {name}예요. 이게 맞나요?');

      await expect(new AgentTextBook(portOf(data)).load()).rejects.toThrow(/question\.confirm_site.*\{host\}/);
    });

    it.each(['change', 'read', 'owner'] as const)(
      '[when]:the %s word list is empty, [then]:the error names it',
      async (kind) => {
        const data = { ...seeded, words: seeded.words.filter((row) => row.kind !== kind) };

        await expect(new AgentTextBook(portOf(data)).load()).rejects.toThrow(new RegExp(`word list.*${kind}`));
      },
    );

    it('[when]:several things are wrong, [then]:one error names them all', async () => {
      const data = { texts: without('tool.drag').texts.filter((row) => row.key !== 'option.yes'), words: [] };

      await expect(new AgentTextBook(portOf(data)).load()).rejects.toThrow(/tool\.drag.*option\.yes.*change/s);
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
