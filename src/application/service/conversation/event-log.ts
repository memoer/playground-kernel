import { Inject, Injectable } from '@nestjs/common';
import {
  CONVERSATION_EVENT_PORT,
  type ConversationEvent,
  type ConversationEventPort,
  type ConversationEventType,
} from '@/application/port/outbound/conversation-event.port.js';
import { RUN_PORT, type RunPort } from '@/application/port/outbound/run.port.js';
import type { BlockSymptom } from '@/domain/enums/run-outcome.js';
import type { RunEvents } from '@/application/service/agent/collaborators.js';
import type { RunContext } from '@/application/service/run/run-context.js';
import { ImageStore } from './image-store.js';

@Injectable()
export class EventLog implements RunEvents {
  public constructor(
    @Inject(CONVERSATION_EVENT_PORT) private readonly events: ConversationEventPort,
    @Inject(RUN_PORT) private readonly runs: RunPort,
    private readonly images: ImageStore,
  ) {}

  public async append(conversationId: string, type: ConversationEventType, payload: object): Promise<void> {
    await this.events.insertNextByConversationId(conversationId, type, payload);
  }

  public after(conversationId: string, seq: number): Promise<ConversationEvent[]> {
    const maxEventsPerRead = 200;
    return this.events.findAllByConversationIdAfterSeq(conversationId, seq, maxEventsPerRead);
  }

  public async step(run: RunContext, text: string): Promise<void> {
    await this.append(run.conversationId, 'step', { runId: run.runId, text });
  }

  public async notice(run: RunContext, text: string): Promise<void> {
    await this.append(run.conversationId, 'notice', { runId: run.runId, text });
  }

  public async image(run: RunContext, pngBase64: string, caption: string): Promise<void> {
    const imageId = crypto.randomUUID();
    this.images.put(run.conversationId, imageId, Buffer.from(pngBase64, 'base64'));
    await this.append(run.conversationId, 'image', { runId: run.runId, imageId, caption });
  }

  public observe(run: RunContext, host: string, symptom: BlockSymptom): Promise<void> {
    return this.runs.recordObservation(run.runId, host, symptom);
  }
}
