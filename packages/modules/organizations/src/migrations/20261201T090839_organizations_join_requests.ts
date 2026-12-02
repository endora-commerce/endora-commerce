import { Migration } from '@mikro-orm/migrations';

/**
 * `organization_join_requests` (`specs/191-membership-join-requests/`
 * data-model §1): a registrant's request to join the Organization that holds
 * the tax ID they registered with, and, once approved, where they were placed.
 *
 * - `organization_id` is the **target** and the tenant anchor; the request is
 *   its record. `placement_organization_id` (the target or one of its
 *   branches, research R-27) is not an anchor; both reference `organizations`.
 * - `customer_account_id` references `customer_accounts` — the acknowledged
 *   mutual edge `email_verification_tokens` already records
 *   (`backend/test/unit/db/acknowledged-fk-edges.ts`). That table is created
 *   in the baseline block, so it exists before this module's migrations run.
 * - One open request per account: the partial unique index
 *   `organization_join_requests_open_per_account_uq` (FR-080), which the
 *   Commands answer `409 ORGANIZATION_JOIN_REQUEST_OPEN`.
 * - Checks: the code columns in their sets; `routing` set once a request
 *   was submitted (`pending`, `approved`, `rejected` — a request withdrawn or
 *   expired before its e-mail was confirmed was never routed); `decided_at` set iff the state is final;
 *   the placement and the granted role set iff `approved` (research R-31).
 * - `granted_organization_role_id` has no foreign key: a role deleted later
 *   leaves the history readable.
 *
 * No backfill. `down()` drops the table. Registration is a regeneration:
 * `pnpm --filter backend run composer:generate`.
 */
export class Migration20261201T090839OrganizationsJoinRequests extends Migration {
  override async up(): Promise<void> {
    this.addSql(`
      create table if not exists "organization_join_requests" (
        "id" uuid not null,
        "organization_id" uuid not null,
        "customer_account_id" uuid not null,
        "state" varchar(32) not null default 'awaiting_email_confirmation',
        "origin" varchar(32) not null,
        "routing" varchar(32) null,
        "operator_reason" varchar(32) null,
        "requested_tax_id" varchar(32) not null,
        "requested_name" varchar(255) null,
        "note" varchar(500) null,
        "sales_channel_id" uuid null,
        "language" varchar(8) not null,
        "decided_at" timestamptz null,
        "decided_by_kind" varchar(16) null,
        "decided_by_id" uuid null,
        "rejection_reason" varchar(500) null,
        "placement_organization_id" uuid null,
        "granted_organization_role_id" uuid null,
        "submitted_at" timestamptz null,
        "expires_at" timestamptz not null,
        "version" integer not null default 1,
        "created_at" timestamptz not null,
        "updated_at" timestamptz not null,
        constraint "organization_join_requests_pkey" primary key ("id"),
        constraint "organization_join_requests_organization_fk" foreign key ("organization_id")
          references "organizations" ("id") on delete restrict,
        constraint "organization_join_requests_placement_fk" foreign key ("placement_organization_id")
          references "organizations" ("id") on delete restrict,
        constraint "organization_join_requests_customer_account_fk" foreign key ("customer_account_id")
          references "customer_accounts" ("id") on delete cascade,
        constraint "organization_join_requests_state_check" check ("state" in
          ('awaiting_email_confirmation', 'pending', 'approved', 'rejected', 'withdrawn', 'expired')),
        constraint "organization_join_requests_origin_check" check ("origin" in ('registration', 'port')),
        constraint "organization_join_requests_routing_check" check ("routing" is null or "routing" in
          ('organization_administrators', 'operator')),
        constraint "organization_join_requests_operator_reason_check" check ("operator_reason" is null or "operator_reason" in
          ('setting', 'no_active_administrator', 'target_not_active')),
        constraint "organization_join_requests_decided_by_kind_check" check ("decided_by_kind" is null or "decided_by_kind" in
          ('organization_administrator', 'operator', 'registrant', 'system')),
        constraint "organization_join_requests_routed_check" check
          ("state" not in ('pending', 'approved', 'rejected') or "routing" is not null),
        constraint "organization_join_requests_decided_check" check
          (("decided_at" is not null) = ("state" in ('approved', 'rejected', 'withdrawn', 'expired'))),
        constraint "organization_join_requests_placement_check" check
          ((("placement_organization_id" is not null and "granted_organization_role_id" is not null) = ("state" = 'approved'))
           and (("placement_organization_id" is null) = ("granted_organization_role_id" is null))),
        constraint "organization_join_requests_version_check" check ("version" >= 1)
      );
    `);
    this.addSql(
      `create unique index if not exists "organization_join_requests_open_per_account_uq" on "organization_join_requests" ("customer_account_id") ` +
        `where "state" in ('awaiting_email_confirmation', 'pending');`,
    );
    this.addSql(
      `create index if not exists "organization_join_requests_target_state_created_idx" on "organization_join_requests" ("organization_id", "state", "created_at");`,
    );
    this.addSql(
      `create index if not exists "organization_join_requests_state_expires_idx" on "organization_join_requests" ("state", "expires_at");`,
    );
    this.addSql(
      `create index if not exists "organization_join_requests_customer_account_idx" on "organization_join_requests" ("customer_account_id");`,
    );
    this.addSql(
      `create index if not exists "organization_join_requests_placement_idx" on "organization_join_requests" ("placement_organization_id");`,
    );
  }

  override async down(): Promise<void> {
    this.addSql(`drop table if exists "organization_join_requests";`);
  }
}
