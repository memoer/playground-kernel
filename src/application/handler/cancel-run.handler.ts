import { Inject, Injectable } from '@nestjs/common';
import type { CancelRun, CancelRunInput, CancelRunResult } from '@/application/port/inbound/cancel-run.port.js';
import { CONVERSATION_PORT, type ConversationPort } from '@/application/port/outbound/conversation.port.js';
import { RUN_PORT, type RunPort } from '@/application/port/outbound/run.port.js';
import { RunRegistry } from '@/application/service/run/run-registry.js';

@Injectable()
export class CancelRunHandler implements CancelRun {
  public constructor(
    @Inject(CONVERSATION_PORT) private readonly conversations: ConversationPort,
    @Inject(RUN_PORT) private readonly runs: RunPort,
    private readonly registry: RunRegistry,
  ) {}

  public async execute(input: CancelRunInput): Promise<CancelRunResult> {
    const conversation = await this.conversations.findByIdAndUserId(input.conversationId, input.userId);
    const run = conversation ? await this.runs.findById(input.runId) : null;
    if (!run || run.conversationId !== conversation?.id) {
      return { status: 'not_found' };
    }
    this.registry.cancel(run.id);
    return { status: 'accepted' };
  }
}
