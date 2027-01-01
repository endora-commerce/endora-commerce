import type { EntityManager } from '@mikro-orm/postgresql';
import { ErasurePassRunRecord } from './erasure-pass-run.entity.js';

export interface ErasurePassRunNote {
  readonly moduleId: string;
  readonly passId: string;
  readonly completedAt: Date | null;
  readonly failedAt: Date | null;
}

/** Where the erasure passes note how their runs ended (issue #3966). */
export interface ErasurePassRuns {
  note(moduleId: string, passId: string, ending: 'completed' | 'failed'): Promise<void>;
  all(): Promise<readonly ErasurePassRunNote[]>;
}

/**
 * The database's clock dates a run, so that the processes agree. One statement a run: of two that end at once
 * the later one stands. It holds the registration, so a module that is being uninstalled gets no row after its
 * own was deleted, and one without a registration gets none.
 */
const NOTE = `insert into "erasure_pass_runs" as "r" ("module_id", "pass_id", "completed_at", "failed_at")
  select "m"."module_id", ?, case when ? then clock_timestamp() end, case when ? then null else clock_timestamp() end
    from "module_registrations" "m" where "m"."module_id" = ? and "m"."state" <> 'uninstalled' for share
  on conflict ("module_id", "pass_id") do update
    set "completed_at" = coalesce(excluded."completed_at", "r"."completed_at"), "failed_at" = excluded."failed_at"`;

export function databaseErasurePassRuns(emFactory: () => EntityManager): ErasurePassRuns {
  return {
    async note(moduleId, passId, ending) {
      // command-coverage-ignore: the bookkeeping of a scheduled run, whose erasures are the audited writes;
      // it has no actor, and nothing here to undo.
      const completed = ending === 'completed';
      await emFactory().execute(NOTE, [passId, completed, completed, moduleId]);
    },
    async all() {
      const rows = await emFactory().find(ErasurePassRunRecord, {});
      return rows.map(({ moduleId, passId, completedAt, failedAt }) => ({
        moduleId,
        passId,
        completedAt: completedAt ?? null,
        failedAt: failedAt ?? null,
      }));
    },
  };
}
