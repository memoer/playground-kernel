export const GET_IMAGE = Symbol('GET_IMAGE');

export interface GetImageInput {
  userId: string;
  conversationId: string;
  imageId: string;
}

export type GetImageResult = { status: 'found'; png: Buffer } | { status: 'not_found' };

export interface GetImage {
  handle(input: GetImageInput): Promise<GetImageResult>;
}
