import { Migration } from '@mikro-orm/migrations';

/**
 * Orders waiting to join the Project of the quote they were placed from
 * (`specs/223-project-value-and-parties/` data-model DM-1a, research R-3).
 *
 * - `order_id` is the key and has no foreign key: the order is `orders`' record.
 * - A row is unsettled while `settled_at` and `outcome` are both null, and
 *   settled once both are set; the check holds them together.
 * - The partial index serves the scheduled pass's "which unsettled rows are
 *   due", and only unsettled rows are in it.
 *
 * The table holds no Organization, number or amount. `down()` drops it; links
 * already made stay.
 *
 * Registration is a regeneration: run `pnpm --filter backend run composer:generate`
 * and commit the result.
 */
export class Migration20261223T095133ProjectsOrderJoins extends Migration {
  override async up(): Promise<void> {
    this.addSql(`create table if not exists "project_order_joins" (
      "order_id" uuid not null primary key,
      "created_at" timestamptz not null default now(),
      "attempts" integer not null default 0,
      "next_attempt_at" timestamptz not null default now(),
      "settled_at" timestamptz null,
      "outcome" text null,
      constraint "project_order_joins_settled_with_outcome" check (("settled_at" is null) = ("outcome" is null)),
      constraint "project_order_joins_outcome" check ("outcome" in
        ('linked', 'no_project', 'organization_mismatch', 'already_linked', 'no_source', 'by_hand', 'given_up')),
      constraint "project_order_joins_attempts" check ("attempts" >= 0)
    );`);
    this.addSql(
      `create index if not exists "project_order_joins_due_idx" on "project_order_joins" ("next_attempt_at") ` +
        `where "settled_at" is null;`,
    );
  }

  override async down(): Promise<void> {
    this.addSql(`drop table if exists "project_order_joins";`);
  }
}
