import { z } from 'zod';
import type { ToolDefinition } from '@/application/port/outbound/model-session.port.js';

const effect = z
  .enum(['read', 'change'])
  .describe(
    'read 는 보기만 하는 동작, change 는 사이트의 데이터를 바꾸는 동작(장바구니, 주문, 결제, 메시지, 설정, 삭제, 동의)',
  );
const note = z.string().describe('사용자에게 보여줄 한국어 한 문장. 이 동작으로 무엇을 하려는지 적는다');
const ref = (what: string) => z.string().describe(`읽은 페이지에서 ${what}의 ref`);

export const TOOL_INPUTS = {
  find_site: z.object({ name: z.string().describe('사용자가 말한 서비스나 사이트 이름') }),
  confirm_site: z.object({
    name: z.string().describe('사이트 이름'),
    url: z.string().describe('검색으로 찾은 공식 주소'),
    reason: z.string().describe('이 주소를 고른 이유 한 문장'),
  }),
  open_url: z.object({ url: z.string(), effect, note }),
  read_page: z.object({ part: z.number().describe('읽을 부분의 번호. 1부터 시작하고 한 부분은 20,000자다') }),
  look: z.object({}),
  click: z.object({ ref: ref('누를 요소'), effect, note }),
  type: z.object({
    ref: ref('글을 쓸 입력칸'),
    text: z.string().describe('입력할 글'),
    press_enter: z.boolean().describe('입력 뒤 Enter 를 누를지'),
    effect,
    note,
  }),
  click_at: z.object({
    x: z.number().describe('스크린샷 기준 가로 좌표(픽셀)'),
    y: z.number().describe('스크린샷 기준 세로 좌표(픽셀)'),
    text: z.string().nullable().describe('누른 뒤 입력할 글. 입력이 없으면 null'),
    effect,
    note,
  }),
  drag: z.object({
    from_x: z.number(),
    from_y: z.number(),
    to_x: z.number(),
    to_y: z.number(),
    effect,
    note,
  }),
  scroll: z.object({
    x: z.number().describe('스크롤할 지점의 가로 좌표'),
    y: z.number().describe('스크롤할 지점의 세로 좌표'),
    steps: z.number().describe('아래로 내릴 칸 수. 위로 올리려면 음수'),
  }),
  log_in: z.object({
    username_ref: z.string().nullable().describe('읽은 페이지에서 아이디나 이메일 입력칸의 ref. 입력칸이 없으면 null'),
    password_ref: z.string().nullable().describe('읽은 페이지에서 비밀번호 입력칸의 ref. 비밀번호 칸이 없으면 null'),
    submit_ref: z.string().nullable().describe('로그인 버튼의 ref. 없으면 null'),
    methods: z
      .array(z.string())
      .describe('로그인 페이지에 실제로 보이는 로그인 방법의 이름들(예: 카카오, 네이버, 이메일)'),
  }),
  confirm_login: z.object({ signed_in: z.boolean().describe('로그인 뒤 페이지에서 로그인된 것을 확인했는지') }),
  ask_user: z.object({
    question: z.string().describe('사용자에게 할 한국어 질문. 왜 필요한지 함께 적는다'),
    options: z.array(z.string()).describe('고를 수 있는 선택지, 0개에서 5개. 직접 입력을 받으려면 빈 목록'),
    recommended: z.number().nullable().describe('권하는 선택지의 번호(0부터). 없으면 null'),
  }),
  show_screen: z.object({ caption: z.string().describe('화면과 함께 보여줄 한국어 설명') }),
  hand_over: z.object({ request: z.string().describe('사용자가 직접 해야 할 일을 한국어로 설명') }),
  finish: z.object({
    answer: z.string().describe('사용자에게 보여줄 최종 답'),
    result: z.enum(['succeeded', 'failed', 'unknown']),
  }),
};

export type ToolName = keyof typeof TOOL_INPUTS;
export type ToolInput<N extends ToolName> = z.infer<(typeof TOOL_INPUTS)[N]>;

const DESCRIPTIONS: Record<ToolName, string> = {
  find_site:
    '이미 알고 있는 사이트 목록에서 이름으로 찾는다. 사용자가 서비스를 말하면 가장 먼저 부른다. 맞는 사이트들을 돌려주거나, 없으면 NOT_LISTED 를 돌려준다.',
  confirm_site:
    'web_search 로 찾은 사이트가 맞는지 사용자에게 묻는다. 목록에 없는 사이트를 처음 열기 전에 부른다. CONFIRMED, 사용자가 직접 적은 주소, REJECTED 중 하나를 돌려준다.',
  open_url: '주소를 연다. 확인된 사이트의 주소와, 이번 실행에서 이미 본 정확한 주소만 열린다. 열린 페이지를 돌려준다.',
  read_page:
    '현재 페이지의 글과 누를 수 있는 요소를 읽는다. 페이지가 길면 여러 부분으로 나뉘니 part 를 올려가며 읽는다. 동작 뒤에 결과를 확인할 때도 쓴다.',
  look: '현재 화면의 스크린샷을 본다. 글로 읽히지 않는 화면(그림, 캔버스, 앱처럼 만든 화면)이거나 읽은 내용이 이상할 때 쓴다.',
  click: '읽은 페이지의 요소를 ref 로 누른다. 바뀐 페이지를 돌려주고, 바뀐 것이 없으면 스크린샷을 돌려준다.',
  type: '입력칸에 글을 쓴다. 비밀번호 칸에는 쓸 수 없다. 로그인은 log_in 으로 한다. 바뀐 페이지를 돌려준다.',
  click_at:
    'ref 가 없는 요소를 스크린샷의 좌표로 누른다. click 으로 되지 않을 때만 쓴다. 누른 뒤 글을 입력하려면 text 를 채운다.',
  drag: '스크린샷의 좌표에서 좌표로 끌어다 놓는다. 슬라이더나 지도처럼 끌어야 하는 화면에 쓴다.',
  scroll: '좌표 위에서 화면을 스크롤하고 스크린샷을 돌려준다. 읽은 글에 없는 부분이 화면 아래에 있을 때 쓴다.',
  log_in:
    '로그인 페이지를 읽은 뒤 부른다. 입력칸과 로그인 버튼의 ref 를 넘기고, 없는 것은 null 로 둔다. 이메일, 카카오, GitHub 버튼만 있는 사이트는 password_ref 를 null 로 하고 methods 에 보이는 방법을 채운다. 아이디와 비밀번호는 코드가 사용자에게 직접 받아 넣으니 모델은 값을 모른다. 로그인 상태를 돌려준 뒤 페이지를 돌려준다.',
  confirm_login: 'log_in 뒤에 페이지를 보고 로그인됐는지 알린다. 실패했다면 signed_in 을 false 로 한다.',
  ask_user:
    '사용자에게 묻고 답을 기다린다. 사용자만 아는 사실이나 사용자가 골라야 하는 일에 쓴다. 고른 선택지나 사용자가 적은 글을 돌려준다.',
  show_screen: '지금 브라우저 화면을 사용자에게 보여준다. 글보다 화면으로 설명하는 편이 쉬울 때 ask_user 앞에서 쓴다.',
  hand_over:
    '사용자가 브라우저에서 직접 해야 하는 일(캡차, 본인 인증, 결제 확인)을 넘긴다. 끝나면 DONE, 사용자가 접으면 CANCELLED 와 현재 페이지를 돌려준다.',
  finish: '실행을 끝내고 사용자에게 최종 답을 낸다. 작업을 마칠 때나 더 진행할 수 없을 때 마지막으로 부른다.',
};

const withAnyOf = (node: unknown): unknown => {
  if (Array.isArray(node)) {
    return node.map(withAnyOf);
  }
  if (node && typeof node === 'object') {
    const { type, ...rest } = node as Record<string, unknown>;
    const converted = Object.fromEntries(Object.entries(rest).map(([key, child]) => [key, withAnyOf(child)]));
    if (Array.isArray(type)) {
      return { ...converted, anyOf: type.map((single) => ({ type: single })) };
    }
    return type === undefined ? converted : { type, ...converted };
  }
  return node;
};

export const AGENT_TOOLS: ToolDefinition[] = (Object.keys(TOOL_INPUTS) as ToolName[]).map((name) => {
  const { $schema: _schema, ...schema } = z.toJSONSchema(TOOL_INPUTS[name]);
  return { name, description: DESCRIPTIONS[name], inputSchema: withAnyOf(schema) as Record<string, unknown> };
});
