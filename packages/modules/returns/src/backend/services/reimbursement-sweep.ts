import type { EntityManager } from '@mikro-orm/postgresql';
import { rethrowIfModuleDisabled } from '@endora-commerce/platform/kernel';
import { goodsUnknownUntil, reimbursementAlert, type ReimbursementAlert } from '../domain/reimbursement-deadline.js';
import type { ReturnCase } from '../entities/return-case.entity.js';
import { payoutsPending, reimbursementOf, runningDueAt } from './return-reimbursement-service.js';
import type { WorkRows } from './scheduled-work-probe.js';

/** What the hourly passes about the refund deadline share (issue #905). */

const BATCH = 200;

/** Where a pass writes what it could not do. */
export interface CaseSweepLog {
  warn(context: Record<string, unknown>, message: string): void;
}

/** The ids of `rows`, page by page, and what `each` does with every one of them; one that fails is logged and left for the next tick. */
export async function forEachCase(
  deps: { emFactory: () => EntityManager; log: CaseSweepLog },
  rows: WorkRows,
  each: (id: string) => Promise<boolean>,
): Promise<number> {
  let done = 0;
  let after = '00000000-0000-0000-0000-000000000000';
  for (;;) {
    const page = (await deps
      .emFactory()
      .getConnection()
      .execute(`select c."id" ${rows.from} and c."id" > ? order by c."id" limit ${BATCH}`, [...rows.params, after])) as Array<{ id: string }>;
    for (const { id } of page) {
      try {
        if (await each(id)) done += 1;
      } catch (error) {
        rethrowIfModuleDisabled(error);
        deps.log.warn(
          { returnCaseId: id, error: error instanceof Error ? error.message : String(error) },
          'returns: the refund deadline of a case could not be handled; the next tick retries',
        );
      }
    }
    if (page.length < BATCH) return done;
    after = page[page.length - 1]!.id;
  }
}

/** A case, `c`, in a status that is not terminal. */
export const OPEN_CASE = `c."status_code" in (select s."code" from "return_statuses" s where not s."is_terminal")`;

/** What the bell has to say about the case as it stands. */
export async function reimbursementAlertOf(
  em: EntityManager,
  rc: ReturnCase,
  closed: ReadonlySet<string>,
  now: Date,
): Promise<ReimbursementAlert | null> {
  const shown = reimbursementOf(rc, {
    payoutPending: (await payoutsPending(em, [rc.id])).size > 0,
    closed: closed.has(rc.statusCode),
    now,
  });
  return reimbursementAlert(shown?.state ?? null, {
    pastDue: shown?.pastDue ?? false,
    goodsAskable: !rc.goodsStatedAt && (runningDueAt(rc)?.getTime() ?? Infinity) <= goodsUnknownUntil(now).getTime(),
  });
}
