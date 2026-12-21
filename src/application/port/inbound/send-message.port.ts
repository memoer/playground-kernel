import type { PermissionLevel } from '@/domain/enums/permission-level.js';

export const SEND_MESSAGE = Symbol('SEND_MESSAGE');

export interface SendMessageInput {
  userId: string;
  permissionLevel: PermissionLevel;
  conversationId: string;
  clientMessageId: string;
  text: string;
}

export type SendMessageResult =
  | { status: 'accepted'; runId: string }
  | { status: 'run_in_progress'; activeConversationId: string; activeRunId: string }
  | { status: 'stopping' }
  | { status: 'not_found' };

export interface SendMessage {
  execute(input: SendMessageInput): Promise<SendMessageResult>;
}
