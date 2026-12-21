export const GET_EVENTS = Symbol('GET_EVENTS');

export interface GetEventsInput {
  userId: string;
  conversationId: string;
  after: number;
}

export type GetEventsResult =
  | { status: 'found'; events: { seq: number; type: string; payload: object; createdAt: string }[] }
  | { status: 'not_found' };

export interface GetEvents {
  execute(input: GetEventsInput): Promise<GetEventsResult>;
}
