import type { ImageStore } from '@/application/service/conversation/image-store.js';

export function putImage(store: ImageStore, conversationId: string, png: Buffer): string {
  const imageId = crypto.randomUUID();
  store.put(conversationId, imageId, png);
  return imageId;
}
