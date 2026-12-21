export const CREATE_USER = Symbol('CREATE_USER');

export class EmptyDisplayNameError extends Error {
  public constructor() {
    super('display name is empty');
  }
}

export interface CreateUserInput {
  displayName: string;
}

export interface CreateUserResult {
  userId: string;
  displayName: string;
  accessKey: string;
}

export interface CreateUser {
  execute(input: CreateUserInput): Promise<CreateUserResult>;
}
