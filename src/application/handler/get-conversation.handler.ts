import { Inject, Injectable } from '@nestjs/common';
import type {
  GetConversation,
  GetConversationInput,
  GetConversationResult,
} from '@/application/port/inbound/get-conversation.port.js';
import { CONVERSATION_PORT, type ConversationPort } from '@/application/port/outbound/conversation.port.js';
import { QUESTION_PORT, type QuestionPort } from '@/application/port/outbound/question.port.js';
import { RUN_PORT, type RunPort } from '@/application/port/outbound/run.port.js';

@Injectable()
export class GetConversationHandler implements GetConversation {
  public constructor(
    @Inject(CONVERSATION_PORT) private readonly conversations: ConversationPort,
    @Inject(RUN_PORT) private readonly runs: RunPort,
    @Inject(QUESTION_PORT) private readonly questions: QuestionPort,
  ) {}

  public async execute(input: GetConversationInput): Promise<GetConversationResult> {
    const conversation = await this.conversations.findByIdAndUserId(input.conversationId, input.userId);
    if (!conversation) {
      return { status: 'not_found' };
    }
    const active = await this.runs.findActiveByUserId(input.userId);
    const open = await this.questions.findPendingByConversationId(conversation.id);
    return {
      status: 'found',
      conversationId: conversation.id,
      activeRunId: active?.conversationId === conversation.id ? active.id : null,
      openQuestion: open?.payload ?? null,
      lastSeq: conversation.lastEventSeq,
    };
  }
}
