export const DELETE_MY_LOGINS = Symbol('DELETE_MY_LOGINS');

export interface DeleteMyLoginsInput {
  userId: string;
}

export type DeleteMyLoginsResult = { status: 'deleted' } | { status: 'run_in_progress' };

export interface DeleteMyLogins {
  handle(input: DeleteMyLoginsInput): Promise<DeleteMyLoginsResult>;
}
