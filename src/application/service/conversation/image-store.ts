import { Injectable } from '@nestjs/common';

@Injectable()
export class ImageStore {
  private readonly byConversation = new Map<string, Map<string, Buffer>>();
  private totalBytes = 0;

  public put(conversationId: string, png: Buffer): string {
    const imagesPerConversation = 20;
    const imageId = crypto.randomUUID();
    const images = this.byConversation.get(conversationId) ?? new Map<string, Buffer>();
    images.set(imageId, png);
    this.totalBytes += png.length;
    for (const [oldId, oldPng] of images) {
      if (images.size <= imagesPerConversation) {
        break;
      }
      images.delete(oldId);
      this.totalBytes -= oldPng.length;
    }
    this.byConversation.delete(conversationId);
    this.byConversation.set(conversationId, images);
    this.dropOldestWhileOverTotalLimit();
    return imageId;
  }

  public get(conversationId: string, imageId: string): Buffer | null {
    return this.byConversation.get(conversationId)?.get(imageId) ?? null;
  }

  public dropConversation(conversationId: string): void {
    const images = this.byConversation.get(conversationId);
    if (images === undefined) {
      return;
    }
    for (const png of images.values()) {
      this.totalBytes -= png.length;
    }
    this.byConversation.delete(conversationId);
  }

  private dropOldestWhileOverTotalLimit(): void {
    const totalByteLimit = 200 * 1024 * 1024;
    for (const conversationId of this.byConversation.keys()) {
      if (this.totalBytes <= totalByteLimit || this.byConversation.size <= 1) {
        break;
      }
      this.dropConversation(conversationId);
    }
  }
}
