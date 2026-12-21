import { Injectable } from '@nestjs/common';

export const IMAGES_PER_CONVERSATION = 20;

@Injectable()
export class ImageStore {
  private readonly byConversation = new Map<string, Map<string, Buffer>>();

  public put(conversationId: string, png: Buffer): string {
    const imageId = crypto.randomUUID();
    const images = this.byConversation.get(conversationId) ?? new Map<string, Buffer>();
    images.set(imageId, png);
    for (const oldId of images.keys()) {
      if (images.size <= IMAGES_PER_CONVERSATION) {
        break;
      }
      images.delete(oldId);
    }
    this.byConversation.set(conversationId, images);
    return imageId;
  }

  public get(conversationId: string, imageId: string): Buffer | null {
    return this.byConversation.get(conversationId)?.get(imageId) ?? null;
  }

  public dropConversation(conversationId: string): void {
    this.byConversation.delete(conversationId);
  }
}
