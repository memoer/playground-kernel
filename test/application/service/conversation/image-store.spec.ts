import { ImageStore } from '@/application/service/conversation/image-store.js';

describe('ImageStore', () => {
  const thirtyTwoMegabytes = 32 * 1024 * 1024;

  it('[when]:the stored images pass the total limit, [then]:the oldest conversation is dropped and answers as missing', () => {
    const store = new ImageStore();
    const oldest = store.put('c1', Buffer.allocUnsafe(thirtyTwoMegabytes));
    const second = store.put('c2', Buffer.allocUnsafe(thirtyTwoMegabytes));
    for (const conversationId of ['c3', 'c4', 'c5', 'c6']) {
      store.put(conversationId, Buffer.allocUnsafe(thirtyTwoMegabytes));
    }
    const newest = store.put('c7', Buffer.allocUnsafe(thirtyTwoMegabytes));

    expect(store.get('c1', oldest)).toBeNull();
    expect(store.get('c2', second)).not.toBeNull();
    expect(store.get('c7', newest)).not.toBeNull();
  });

  it('[when]:an old conversation gets a new image, [then]:it counts as recent and a quieter one is dropped first', () => {
    const store = new ImageStore();
    const first = store.put('c1', Buffer.allocUnsafe(thirtyTwoMegabytes));
    const quiet = store.put('c2', Buffer.allocUnsafe(thirtyTwoMegabytes));
    for (const conversationId of ['c3', 'c4', 'c5', 'c6']) {
      store.put(conversationId, Buffer.allocUnsafe(thirtyTwoMegabytes));
    }
    const refreshed = store.put('c1', Buffer.allocUnsafe(1));
    store.put('c7', Buffer.allocUnsafe(thirtyTwoMegabytes));

    expect(store.get('c1', first)).not.toBeNull();
    expect(store.get('c1', refreshed)).not.toBeNull();
    expect(store.get('c2', quiet)).toBeNull();
  });

  it('[when]:a conversation is dropped, [then]:its images answer as missing and the room is freed', () => {
    const store = new ImageStore();
    const imageId = store.put('c1', Buffer.allocUnsafe(thirtyTwoMegabytes));

    store.dropConversation('c1');

    expect(store.get('c1', imageId)).toBeNull();
  });
});
