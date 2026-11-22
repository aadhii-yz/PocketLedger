import type { LedgerDO } from "./ledger-do";

export interface Env {
  LEDGER: DurableObjectNamespace<LedgerDO>;
  ASSETS: Fetcher;
  IMPORT_TOKEN: string;
  JWT_SECRET: string;
  BACKUPS?: R2Bucket;
  BACKUP_PREFIX?: string;
}
