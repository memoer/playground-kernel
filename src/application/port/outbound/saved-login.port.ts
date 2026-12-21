export const SAVED_LOGIN_PORT = Symbol('SAVED_LOGIN_PORT');

export type SavedLoginStatus = 'collecting' | 'trial' | 'kept' | 'needs_update' | 'deleting';

export interface SavedLogin {
  id: string;
  userId: string;
  loginHost: string;
  itemKey: string;
  itemId: string | null;
  runId: string | null;
  status: SavedLoginStatus;
}

export interface NewSavedLogin {
  userId: string;
  loginHost: string;
  itemKey: string;
  runId: string;
}

export interface SavedLoginPort {
  findByUserIdAndLoginHost(userId: string, loginHost: string): Promise<SavedLogin | null>;
  findAllByUserId(userId: string): Promise<SavedLogin[]>;
  findAllByStatuses(statuses: SavedLoginStatus[]): Promise<SavedLogin[]>;
  findAllByUserIdAndStatuses(userId: string, statuses: SavedLoginStatus[]): Promise<SavedLogin[]>;
  findAllByRunIdAndStatuses(runId: string, statuses: SavedLoginStatus[]): Promise<SavedLogin[]>;
  findAllUserIds(): Promise<string[]>;
  insertCollecting(login: NewSavedLogin): Promise<SavedLogin>;
  updateItemIdById(id: string, itemId: string): Promise<void>;
  updateStatusById(id: string, status: SavedLoginStatus): Promise<void>;
  updateRunIdById(id: string, runId: string): Promise<void>;
  deleteById(id: string): Promise<void>;
  deleteAllByUserId(userId: string): Promise<void>;
}
