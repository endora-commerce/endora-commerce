import type { EntityManager } from '@mikro-orm/postgresql';
import type { CommandBus } from '@endora-commerce/platform/commands';
import {
  pruneRetainedDataCommand,
  retentionCutoffs,
  type RetentionPruneResult,
} from '../commands/review-retention.command.js';

/** The retention pass of the maintenance run (`specs/215-product-reviews/` research R-30). */
export class ReviewRetentionService {
  constructor(private readonly deps: { emFactory: () => EntityManager; commandBus: Pick<CommandBus, 'run'> }) {}

  /** Whether anything is past its period at `now` — yes or no, so the run can ask outside a scope. */
  async hasWork(now: Date): Promise<boolean> {
    const { reportsResolvedBefore, rejectedBefore, requestsClosedBefore, writtenBefore } = retentionCutoffs(now);
    const rows = (await this.deps
      .emFactory()
      .getConnection()
      .execute(
        `select exists (select 1 from "product_review_reports" where "status" <> 'open' and "resolved_at" < ?)
             or exists (select 1 from "product_reviews"
                         where "status" = 'rejected' and "internal_note" is not null and "status_changed_at" < ?)
             or exists (select 1 from "product_review_requests" where "status" <> 'scheduled' and "updated_at" < ?)
             or exists (select 1 from "product_review_author_writes" where "at" < ?) as "any"`,
        [reportsResolvedBefore, rejectedBefore, requestsClosedBefore, writtenBefore],
      )) as Array<{ any: boolean }>;
    return rows[0]?.any === true;
  }

  run(now: Date): Promise<RetentionPruneResult> {
    return this.deps.commandBus.run(pruneRetainedDataCommand(now));
  }
}
