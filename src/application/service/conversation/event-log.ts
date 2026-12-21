import { Inject, Injectable } from '@nestjs/common';
import {
  CONVERSATION_EVENT_PORT,
  type ConversationEvent,
  type ConversationEventPort,
  type ConversationEventType,
} from '@/application/port/outbound/conversation-event.port.js';
import type { BlockSymptom } from '@/domain/enums/run-outcome.js';
import type { RunEvents } from '../agent/collaborators.js';
import type { RunContext } from '../run/run-context.js';
import { ImageStore } from './image-store.js';

export const MAX_EVENTS_PER_READ = 200;

@Injectable()
export class EventLog implements RunEvents {
  public constructor(
    @Inject(CONVERSATION_EVENT_PORT) private readonly events: ConversationEventPort,
    private readonly images: ImageStore,
  ) {}

  public append(conversationId: string, type: ConversationEventType, payload: object): Promise<number> {
    return this.events.insertNextByConversationId(conversationId, type, payload);
  }

  public after(conversationId: string, seq: number, limit: number): Promise<ConversationEvent[]> {
    return this.events.findAllByConversationIdAfterSeq(conversationId, seq, Math.min(limit, MAX_EVENTS_PER_READ));
  }

  public async step(run: RunContext, text: string): Promise<void> {
    await this.append(run.conversationId, 'step', { runId: run.runId, text });
  }

  public async notice(run: RunContext, text: string): Promise<void> {
    await this.append(run.conversationId, 'notice', { runId: run.runId, text });
  }

  public async image(run: RunContext, pngBase64: string, caption: string): Promise<void> {
    const imageId = this.images.put(run.conversationId, Buffer.from(pngBase64, 'base64'));
    await this.append(run.conversationId, 'image', { runId: run.runId, imageId, caption });
  }

  public observe(run: RunContext, host: string, symptom: BlockSymptom): Promise<void> {
    return this.events.insertNextObservationByRunId(run.runId, host, symptom);
  }
}
