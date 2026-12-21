import { Inject, Injectable } from '@nestjs/common';
import type { GetImage, GetImageInput, GetImageResult } from '@/application/port/inbound/get-image.port.js';
import { CONVERSATION_PORT, type ConversationPort } from '@/application/port/outbound/conversation.port.js';
import { ImageStore } from '@/application/service/conversation/image-store.js';

@Injectable()
export class GetImageHandler implements GetImage {
  public constructor(
    @Inject(CONVERSATION_PORT) private readonly conversations: ConversationPort,
    private readonly images: ImageStore,
  ) {}

  public async execute(input: GetImageInput): Promise<GetImageResult> {
    const conversation = await this.conversations.findByIdAndUserId(input.conversationId, input.userId);
    const png = conversation ? this.images.get(conversation.id, input.imageId) : null;
    return png ? { status: 'found', png } : { status: 'not_found' };
  }
}
