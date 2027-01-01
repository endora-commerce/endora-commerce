import { OptionalProps } from '@mikro-orm/core';
import { Entity, PrimaryKey, Property } from '@mikro-orm/decorators/legacy';
import { RuleScoped } from '@endora-commerce/platform/tenancy';

/**
 * What became of an order noted for joining a Project
 * (`specs/223-project-value-and-parties/` data-model DM-1a,
 * contracts/ports-and-events.md §4):
 *
 * - `linked` — the scheduled join linked it, in the link's own transaction;
 * - `no_source` — the order names no quote;
 * - `no_project` — its quote is linked to no Project;
 * - `organization_mismatch` — the order's Organization is not one of that Project's;
 * - `already_linked` — the order is in a Project already;
 * - `by_hand` — somebody linked or unlinked the order before the join did;
 * - `given_up` — every attempt for seven days failed.
 */
export type ProjectOrderJoinOutcome =
  | 'linked'
  | 'no_source'
  | 'no_project'
  | 'organization_mismatch'
  | 'already_linked'
  | 'by_hand'
  | 'given_up';

/**
 * An order waiting to join the Project of the quote it was placed from
 * (research R-3). Written by the `order.created.v1` subscriber, settled once by
 * the scheduled join or by a link or unlink of the order by hand, and kept, so
 * an order is considered once. It holds no Organization, number or amount: the
 * order is read through its owner's port each time.
 *
 * Rows are written and settled in plain SQL with `where "settled_at" is null`;
 * this class maps the table for the ORM's schema check and the tests.
 */
@RuleScoped()
@Entity({ tableName: 'project_order_joins' })
export class ProjectOrderJoin {
  [OptionalProps]?: 'createdAt' | 'attempts' | 'nextAttemptAt' | 'settledAt' | 'outcome';

  /** Another module's record: no foreign key. */
  @PrimaryKey({ type: 'uuid' })
  orderId!: string;

  @Property({ type: 'datetime' })
  createdAt: Date = new Date();

  /** Failed attempts so far. */
  @Property({ type: 'integer' })
  attempts: number = 0;

  @Property({ type: 'datetime' })
  nextAttemptAt: Date = new Date();

  @Property({ type: 'datetime', nullable: true })
  settledAt?: Date | null;

  @Property({ type: 'text', nullable: true })
  outcome?: ProjectOrderJoinOutcome | null;
}
