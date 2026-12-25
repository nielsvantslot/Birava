import { purgeExpiredDeletedAccounts } from "@/modules/identity";
import { DAY_MS, type IJob, type JobResult } from "@/modules/jobs/domain/JobDefinition";

/** Erases accounts whose 7-day deletion grace period has passed. Scheduled daily. */
export class PurgeDeletedAccountsJob implements IJob {
  readonly name = "purge-deleted-accounts" as const;
  readonly expectedEveryMs = DAY_MS;
  readonly workBudget = "at most 25 accounts per run; a backlog drains over several runs";

  async run(): Promise<JobResult> {
    const { processed, failed } = await purgeExpiredDeletedAccounts();
    // Erasure is a legal obligation: an account that fails every day must turn the run (and the health check) red.
    if (failed > 0) throw new Error(`${failed} account(s) could not be erased (${processed} erased)`);
    return { rowsProcessed: processed, summary: { processed, failed } };
  }
}
