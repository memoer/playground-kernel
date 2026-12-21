import type { PermissionLevel } from '@/domain/enums/permission-level.js';

export const UPDATE_MY_PERMISSION = Symbol('UPDATE_MY_PERMISSION');

export interface UpdateMyPermissionInput {
  userId: string;
  level: PermissionLevel;
}

export interface UpdateMyPermissionResult {
  permissionLevel: PermissionLevel;
}

export interface UpdateMyPermission {
  execute(input: UpdateMyPermissionInput): Promise<UpdateMyPermissionResult>;
}
