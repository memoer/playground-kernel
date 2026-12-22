import { knownEventSchema, type Question } from '../api/schemas.ts';

type ClosedQuestion = {
  status: 'answered' | 'expired' | 'cancelled';
  optionId?: string | undefined;
  text?: string | undefined;
};

export type ChatItem =
  | { kind: 'user'; id: string; text: string }
  | { kind: 'agent'; id: string; text: string }
  | { kind: 'status'; id: string; text: string; isNotice: boolean }
  | { kind: 'image'; id: string; imageId: string; caption: string }
  | { kind: 'question'; id: string; question: Question; closed: ClosedQuestion | null };

type RawEvent = { seq: number; type: string; payload: unknown };

type TranscriptFields = {
  items: readonly ChatItem[];
  lastSeq: number;
  running: boolean;
  runId: string | null;
  openQuestionId: string | null;
  workingText: string;
};

export class Transcript {
  public static readonly WORKING_TEXT = '작업 중…';

  public readonly items: readonly ChatItem[];
  public readonly lastSeq: number;
  public readonly running: boolean;
  public readonly runId: string | null;
  public readonly openQuestionId: string | null;
  public readonly workingText: string;

  private constructor(fields: TranscriptFields) {
    this.items = fields.items;
    this.lastSeq = fields.lastSeq;
    this.running = fields.running;
    this.runId = fields.runId;
    this.openQuestionId = fields.openQuestionId;
    this.workingText = fields.workingText;
  }

  public static empty(): Transcript {
    return new Transcript({
      items: [],
      lastSeq: 0,
      running: false,
      runId: null,
      openQuestionId: null,
      workingText: Transcript.WORKING_TEXT,
    });
  }

  public get showsWorkingLine(): boolean {
    return this.running && this.openQuestionId === null;
  }

  public get openQuestion(): Question | null {
    const open = this.items.find((item) => item.kind === 'question' && item.id === this.openQuestionId);
    return open?.kind === 'question' ? open.question : null;
  }

  public with(changes: Partial<TranscriptFields>): Transcript {
    return new Transcript({
      items: this.items,
      lastSeq: this.lastSeq,
      running: this.running,
      runId: this.runId,
      openQuestionId: this.openQuestionId,
      workingText: this.workingText,
      ...changes,
    });
  }

  public applyAll(events: readonly RawEvent[]): Transcript {
    return events.reduce<Transcript>((current, event) => current.apply(event), this);
  }

  public apply(raw: RawEvent): Transcript {
    if (raw.seq <= this.lastSeq) {
      return this;
    }
    const base = this.with({ lastSeq: raw.seq });
    const parsed = knownEventSchema.safeParse(raw);
    if (!parsed.success) {
      return base;
    }

    const id = `e${raw.seq}`;
    const event = parsed.data;
    switch (event.type) {
      case 'user_message':
        return Transcript.append(base, { kind: 'user', id, text: event.payload.text });
      case 'run_started':
        return base.with({ running: true, runId: event.payload.runId, workingText: Transcript.WORKING_TEXT });
      case 'step':
        return Transcript.append(base, { kind: 'status', id, text: event.payload.text, isNotice: false }).with({
          workingText: event.payload.text,
        });
      case 'notice':
        return Transcript.append(base, { kind: 'status', id, text: event.payload.text, isNotice: true });
      case 'image':
        return Transcript.append(base, {
          kind: 'image',
          id,
          imageId: event.payload.imageId,
          caption: event.payload.caption ?? '',
        });
      case 'question_asked':
        return Transcript.append(
          base.with({ openQuestionId: event.payload.question.id, workingText: Transcript.WORKING_TEXT }),
          { kind: 'question', id: event.payload.question.id, question: event.payload.question, closed: null },
        );
      case 'question_closed':
        return Transcript.close(base, event.payload);
      case 'run_ended':
        return Transcript.append(
          base.with({ running: false, runId: null, openQuestionId: null, workingText: Transcript.WORKING_TEXT }),
          { kind: 'agent', id, text: event.payload.answer },
        );
      default:
        return event satisfies never;
    }
  }

  private static append(transcript: Transcript, item: ChatItem): Transcript {
    return transcript.with({ items: [...transcript.items, item] });
  }

  private static close(transcript: Transcript, payload: { questionId: string } & ClosedQuestion): Transcript {
    const openQuestionId = transcript.openQuestionId === payload.questionId ? null : transcript.openQuestionId;
    const closed: ClosedQuestion = { status: payload.status, optionId: payload.optionId, text: payload.text };
    const items = transcript.items.map((item) =>
      item.kind === 'question' && item.id === payload.questionId ? { ...item, closed } : item,
    );
    return transcript.with({ openQuestionId, items });
  }
}
