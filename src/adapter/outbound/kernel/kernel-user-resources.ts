import Kernel from '@onkernel/sdk';

export class KernelUserResources {
  public static nameOf(userId: string): string {
    return `user-${userId}`;
  }

  public static isNotFound(error: unknown): boolean {
    return error instanceof Kernel.NotFoundError;
  }
}
