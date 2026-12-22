import { z } from 'zod';

const effect = z
  .enum(['read', 'change'])
  .describe(
    'read 는 보기만 하는 동작, change 는 사이트의 데이터를 바꾸는 동작(장바구니, 주문, 결제, 메시지, 설정, 삭제, 동의)',
  );
const filled = (text: string): boolean => text.trim() !== '';
const point = (value: number): boolean => Number.isFinite(value) && value >= 0;
const placeless = (text: string): boolean =>
  !/\(\s*\d{1,4}\s*,\s*\d{1,4}\s*\)|\d+\s*,\s+\d+|(?<!\d|\d[,.])\d{1,4},\d{1,4}(?![,.]?\d|[원개명건점회])|(?<![a-z])[xy]\s*[=:]\s*\d+|\d+\s*(?:px|픽셀)|좌표/iu.test(
    text,
  );
const note = z
  .string()
  .refine(filled, 'must not be empty')
  .describe('사용자에게 보여줄 한국어 한 문장. 이 동작으로 무엇을 하려는지 적는다');
const ref = (what: string) => z.string().refine(filled, 'must not be empty').describe(`읽은 페이지에서 ${what}의 ref`);
const target = (what: string) =>
  z
    .string()
    .refine(filled, 'must not be empty')
    .refine(placeless, 'must not hold coordinates or pixel sizes')
    .describe(
      `${what}이 무엇이고 화면에서 어떻게 보이는지 적은 짧은 한국어. 예: 오른쪽 위 톱니바퀴. 좌표, 픽셀 값, ref 는 적지 않는다`,
    );

export const TOOL_INPUTS = {
  find_site: z.object({ name: z.string().describe('사용자가 말한 서비스나 사이트 이름') }),
  confirm_site: z.object({
    name: z.string().describe('사이트 이름'),
    url: z.string().describe('검색으로 찾은 공식 주소'),
    reason: z.string().describe('이 주소를 고른 이유 한 문장'),
  }),
  open_url: z.object({ url: z.string(), effect, note }),
  read_page: z.object({
    part: z
      .number()
      .refine((part) => Number.isInteger(part) && part >= 1, 'must be a whole number from 1')
      .describe('읽을 부분의 번호. 1부터 시작하고 한 부분은 20,000자다'),
  }),
  look: z.object({}),
  click: z.object({ ref: ref('누를 요소'), target: target('누를 것'), effect, note }),
  type: z.object({
    ref: ref('글을 쓸 입력칸'),
    text: z.string().describe('입력할 글'),
    press_enter: z.boolean().describe('입력 뒤 Enter 를 누를지'),
    effect,
    note,
  }),
  click_at: z.object({
    x: z.number().refine(point, 'must be zero or more').describe('스크린샷 기준 가로 좌표(픽셀)'),
    y: z.number().refine(point, 'must be zero or more').describe('스크린샷 기준 세로 좌표(픽셀)'),
    text: z.string().nullable().describe('누른 뒤 입력할 글. 입력이 없으면 null'),
    target: target('누를 것'),
    effect,
    note,
  }),
  drag: z.object({
    from_x: z.number().refine(point, 'must be zero or more'),
    from_y: z.number().refine(point, 'must be zero or more'),
    to_x: z.number().refine(point, 'must be zero or more'),
    to_y: z.number().refine(point, 'must be zero or more'),
    target: target('끌어 옮길 것'),
    effect,
    note,
  }),
  scroll: z.object({
    x: z.number().refine(point, 'must be zero or more').describe('스크롤할 지점의 가로 좌표'),
    y: z.number().refine(point, 'must be zero or more').describe('스크롤할 지점의 세로 좌표'),
    steps: z
      .number()
      .refine(
        (steps) => Number.isInteger(steps) && steps !== 0 && Math.abs(steps) <= 50,
        'must be a whole number from -50 to 50, not 0',
      )
      .describe('아래로 내릴 칸 수. 위로 올리려면 음수'),
  }),
  log_in: z.object({
    username_ref: z
      .string()
      .refine(filled, 'must not be empty')
      .nullable()
      .describe('읽은 페이지에서 아이디나 이메일 입력칸의 ref. 입력칸이 없으면 null'),
    password_ref: z
      .string()
      .refine(filled, 'must not be empty')
      .nullable()
      .describe('읽은 페이지에서 비밀번호 입력칸의 ref. 비밀번호 칸이 없으면 null'),
    submit_ref: z.string().refine(filled, 'must not be empty').nullable().describe('로그인 버튼의 ref. 없으면 null'),
    methods: z
      .array(z.string())
      .describe('로그인 페이지에 실제로 보이는 로그인 방법의 이름들(예: 카카오, 네이버, 이메일)'),
  }),
  confirm_login: z.object({ signed_in: z.boolean().describe('로그인 뒤 페이지에서 로그인된 것을 확인했는지') }),
  ask_user: z
    .object({
      question: z
        .string()
        .refine(filled, 'must not be empty')
        .describe('사용자에게 할 한국어 질문. 왜 필요한지 함께 적는다'),
      options: z
        .array(z.string())
        .refine((options) => options.length <= 5 && options.every(filled), 'must be 0 to 5 non-empty texts')
        .describe('고를 수 있는 선택지, 0개에서 5개. 직접 입력을 받으려면 빈 목록'),
      recommended: z.number().nullable().describe('권하는 선택지의 번호(0부터). 없으면 null'),
    })
    .refine(
      ({ options, recommended }) =>
        recommended === null || (Number.isInteger(recommended) && recommended >= 0 && recommended < options.length),
      { error: 'must be the number of one of the options', path: ['recommended'] },
    ),
  show_screen: z.object({
    caption: z.string().refine(filled, 'must not be empty').describe('화면과 함께 보여줄 한국어 설명'),
  }),
  hand_over: z.object({ request: z.string().describe('사용자가 직접 해야 할 일을 한국어로 설명') }),
  finish: z.object({
    answer: z.string().refine(filled, 'must not be empty').describe('사용자에게 보여줄 최종 답'),
    result: z.enum(['succeeded', 'failed', 'unknown']),
  }),
};

export type ToolName = keyof typeof TOOL_INPUTS;
export type ToolInput<N extends ToolName> = z.infer<(typeof TOOL_INPUTS)[N]>;
