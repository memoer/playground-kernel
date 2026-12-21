export const CANCEL_RUN = Symbol('CANCEL_RUN');

export interface CancelRunInput {
  userId: string;
  conversationId: string;
  runId: string;
}

export type CancelRunResult = { status: 'accepted' } | { status: 'not_found' };

export interface CancelRun {
  execute(input: CancelRunInput): Promise<CancelRunResult>;
}
