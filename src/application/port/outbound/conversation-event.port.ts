import type { BlockSymptom } from '@/domain/enums/run-outcome.js';

export const CONVERSATION_EVENT_PORT = Symbol('CONVERSATION_EVENT_PORT');

export type ConversationEventType =
  'user_message' | 'run_started' | 'step' | 'notice' | 'image' | 'question_asked' | 'question_closed' | 'run_ended';

export interface ConversationEvent {
  seq: number;
  type: ConversationEventType;
  payload: object;
  createdAt: string;
}

export interface ConversationEventPort {
  insertNextByConversationId(conversationId: string, type: ConversationEventType, payload: object): Promise<number>;
  findAllByConversationIdAfterSeq(
    conversationId: string,
    afterSeq: number,
    limit: number,
  ): Promise<ConversationEvent[]>;
  insertNextObservationByRunId(runId: string, host: string, symptom: BlockSymptom): Promise<void>;
}
