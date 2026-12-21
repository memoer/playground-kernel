import type { PermissionLevel } from '@/domain/enums/permission-level.js';

export const GET_ME = Symbol('GET_ME');

export interface GetMeInput {
  displayName: string;
  permissionLevel: PermissionLevel;
}

export interface GetMeResult {
  displayName: string;
  permissionLevel: PermissionLevel;
}

export interface GetMe {
  execute(input: GetMeInput): Promise<GetMeResult>;
}
