import { Inject, Injectable } from '@nestjs/common';
import type {
  DeleteConversation,
  DeleteConversationInput,
  DeleteConversationResult,
} from '@/application/port/inbound/delete-conversation.port.js';
import { BROWSER_PAGES, type BrowserPages } from '@/application/port/outbound/browser-page.port.js';
import { CONVERSATION_PORT, type ConversationPort } from '@/application/port/outbound/conversation.port.js';
import { ImageStore } from '@/application/service/conversation/image-store.js';
import { RunRegistry } from '@/application/service/run/run-registry.js';

@Injectable()
export class DeleteConversationHandler implements DeleteConversation {
  public constructor(
    @Inject(CONVERSATION_PORT) private readonly conversations: ConversationPort,
    private readonly registry: RunRegistry,
    @Inject(BROWSER_PAGES) private readonly pages: BrowserPages,
    private readonly images: ImageStore,
  ) {}

  public async execute(input: DeleteConversationInput): Promise<DeleteConversationResult> {
    const conversation = await this.conversations.findByIdAndUserId(input.conversationId, input.userId);
    if (!conversation) {
      return { status: 'not_found' };
    }
    await this.registry.cancelConversation(conversation.id);
    await this.pages.endConversation(conversation.id);
    this.images.dropConversation(conversation.id);
    await this.conversations.deleteById(conversation.id);
    return { status: 'deleted' };
  }
}
