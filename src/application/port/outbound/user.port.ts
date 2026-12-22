import type { PermissionLevel } from '@/domain/enums/permission-level.js';

export const USER_PORT = Symbol('USER_PORT');

export interface UserRecord {
  id: string;
  displayName: string;
  permissionLevel: PermissionLevel;
}

export interface UserPort {
  findActiveByAccessKeyHash(accessKeyHash: string): Promise<UserRecord | null>;
  findAllIds(): Promise<string[]>;
  insertDisplayNameAndAccessKeyHash(displayName: string, accessKeyHash: string): Promise<UserRecord>;
  updatePermissionLevelById(id: string, permissionLevel: PermissionLevel): Promise<void>;
}
