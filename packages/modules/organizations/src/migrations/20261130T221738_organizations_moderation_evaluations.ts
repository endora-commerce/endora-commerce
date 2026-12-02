import { Migration } from '@mikro-orm/migrations';

/**
 * `organization_moderation_evaluations` — one row per applied evaluation of the
 * `organizations.moderation` policy point (`specs/188-policy-points/`
 * `data-model.md` §5, research R-15).
 *
 * Written only by `organization.moderation.record_evaluation`, in the same
 * transaction as any approval it applies. Codes and ids only: the reasons,
 * the failed and the skipped participants, and an input digest that never
 * holds a tax ID, a name or an e-mail. The index serves "the latest evaluation
 * per Organization", read with one `distinct on ("organization_id")` per
 * page of the moderation queue.
 *
 * The foreign key is this module's own table, and cascades a hard delete:
 * the rows are the Organization's history and live as long as it does. No
 * data migration runs (FR-044) — an Organization registered before this
 * release has no row and reads "No automatic evaluation".
 *
 * Registration is a regeneration: run
 * `pnpm --filter backend run composer:generate` and commit the result.
 */
export class Migration20261130T221738OrganizationsModerationEvaluations extends Migration {
  override async up(): Promise<void> {
    this.addSql(`create table if not exists "organization_moderation_evaluations" (
      "id" uuid not null,
      "organization_id" uuid not null,
      "trigger" varchar(32) not null,
      "verdict" varchar(16) not null,
      "reasons" jsonb not null,
      "failed" jsonb not null default '[]',
      "skipped" jsonb not null default '[]',
      "input_digest" jsonb not null,
      "organization_version" int not null,
      "created_at" timestamptz not null default now(),
      constraint "organization_moderation_evaluations_pkey" primary key ("id"),
      constraint "organization_moderation_evaluations_organization_id_foreign"
        foreign key ("organization_id") references "organizations" ("id") on delete cascade,
      constraint "organization_moderation_evaluations_trigger_check"
        check ("trigger" in ('registered', 'registry_lookup_resolved')),
      constraint "organization_moderation_evaluations_verdict_check"
        check ("verdict" in ('approve', 'hold'))
    );`);
    this.addSql(
      `create index if not exists "organization_moderation_evaluations_latest_idx" ` +
        `on "organization_moderation_evaluations" ("organization_id", "created_at" desc);`,
    );
  }

  override async down(): Promise<void> {
    this.addSql(`drop table if exists "organization_moderation_evaluations";`);
  }
}
