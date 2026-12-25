import type { ILogger } from "@/lib/logging/ILogger";

/**
 * Runs work that follows an already committed write (blob cleanup, looking up
 * who to notify). The write stands whatever happens here, so a failure is
 * logged and never reaches the caller as a failed save.
 */
export class BestEffort {
  constructor(private readonly logger: ILogger) {}

  async run(description: string, work: () => Promise<unknown>): Promise<void> {
    try {
      await work();
    } catch (error) {
      this.logger.error(`${description} failed after commit`, { error });
    }
  }
}
