import type Kernel from '@onkernel/sdk';
import { KernelErrorTranslator } from './kernel-error-translator.js';

export class KernelReplays {
  public constructor(
    private readonly client: Kernel,
    private readonly sessionId: string,
  ) {}

  public async start(signal?: AbortSignal): Promise<string> {
    try {
      const replay = await this.client.browsers.replays.start(this.sessionId, {}, { signal });
      return replay.replay_id;
    } catch (error) {
      throw KernelErrorTranslator.unavailable(error);
    }
  }

  public async stop(replayId: string, signal?: AbortSignal): Promise<void> {
    try {
      await this.client.browsers.replays.stop(replayId, { id_or_name: this.sessionId }, { signal });
    } catch (error) {
      throw KernelErrorTranslator.unavailable(error);
    }
  }
}
