import { Migration } from '@mikro-orm/migrations';

/**
 * Quote-led mode (`specs/209-quote-led-crm/` data-model.md §1, §2, §4).
 *
 * 1. `crm_opportunities.payer_organization_id` — the Organization that pays, set only for an
 *    Opportunity created in quote-led mode (FR-016); `on delete restrict`, as Organizations are
 *    archived and a merge re-points first.
 * 2. A fourth stage kind and closing kind, `closed` (FR-053), and a fourth transition cause,
 *    `quote_trigger` (FR-042), with the trigger and the quote that caused the move on the
 *    status history row. Each widened check is dropped and re-added **validated** in this one
 *    migration: the migrator runs every pending migration in one `allOrNothing` transaction,
 *    so a separate `VALIDATE` step would gain nothing — it would scan under the same lock.
 *    Every existing row already holds the wider sets.
 * 3. Four new tables, empty, so their constraints are created valid: the quote ↔ Opportunity
 *    pairing (`crm_quote_opportunities`), the trigger → stage mapping
 *    (`crm_quote_trigger_mappings`, `on delete restrict` to the stage — stricter than the
 *    order-status mapping on purpose, A-2), what each trigger did (`crm_quote_trigger_outcomes`)
 *    and the one-off seed mark (`crm_seed_marks`). The seed itself is a Command, never a
 *    migration (research R-05).
 *
 * `lock_timeout` is 3 s for this step: a busy table fails the migration fast instead of queueing
 * every reader behind it. The migrator runs every pending migration in one transaction
 * (`allOrNothing`), so the setting is put back at the end of `up()` rather than left to the
 * migrations after this one.
 *
 * `down()` refuses, before it changes anything, while a row uses a new value (a `closed` stage
 * or Opportunity, a `quote_trigger` history row) or any pairing exists, and names the counts:
 * the narrower checks could not be restored over them. Otherwise it drops the four tables —
 * their state (trigger mappings, outcomes, the seed mark) is lost — and the columns, and
 * restores the narrower checks, under the same 3 s `lock_timeout` as `up()`.
 */
export class Migration20261208T130308CrmQuoteLedMode extends Migration {
  override async up(): Promise<void> {
    this.addSql(`set local lock_timeout = '3s';`);

    // --- 1. The payer ------------------------------------------------------
    this.addSql(`
      alter table "crm_opportunities"
        add column "payer_organization_id" uuid null,
        add constraint "crm_opportunities_payer_organization_fk" foreign key ("payer_organization_id")
          references "organizations" ("id") on delete restrict;
    `);
    this.addSql(
      `create index "crm_opportunities_payer_organization_id_index" on "crm_opportunities" ("payer_organization_id") where "payer_organization_id" is not null;`,
    );

    // --- 2. The `closed` kind and the `quote_trigger` cause, validated -----------
    this.addSql(`
      alter table "crm_opportunities"
        drop constraint "crm_opportunities_closed_kind_check",
        add constraint "crm_opportunities_closed_kind_check"
          check ("closed_kind" is null or "closed_kind" in ('won', 'lost', 'closed'));
    `);
    this.addSql(`
      alter table "crm_opportunity_statuses"
        drop constraint "crm_opportunity_statuses_kind_check",
        add constraint "crm_opportunity_statuses_kind_check"
          check ("kind" in ('open', 'won', 'lost', 'closed'));
    `);
    this.addSql(`
      alter table "crm_opportunity_status_history"
        add column "cause_quote_request_id" uuid null,
        add column "cause_trigger" varchar(64) null,
        drop constraint "crm_opportunity_status_history_cause_check",
        add constraint "crm_opportunity_status_history_cause_check"
          check ("cause" in ('manual', 'order_status', 'system', 'created', 'quote_trigger')),
        add constraint "crm_opportunity_status_history_trigger_check"
          check (("cause" = 'quote_trigger') = ("cause_trigger" is not null));
    `);

    // --- 3. New tables -----------------------------------------------------
    // The pairing: one row per quote created in the mode (by value — `quote_requests` owns the
    // quote), the retry queue of a failed create, and the marker of a quote's Opportunity.
    this.addSql(`
      create table "crm_quote_opportunities" (
        "id" uuid not null default gen_random_uuid(),
        "quote_request_id" uuid not null,
        "quote_business_id" varchar(64) not null,
        "organization_id" uuid not null,
        "opportunity_id" uuid null,
        "state" varchar(16) not null,
        "skip_reason" varchar(32) null,
        "attempts" int not null default 0,
        "last_error_code" varchar(64) null,
        "last_error" varchar(4000) null,
        "first_failed_at" timestamptz null,
        "next_attempt_at" timestamptz null,
        "shared_trigger_at" timestamptz null,
        "reconciled_at" timestamptz null,
        "created_at" timestamptz not null,
        "updated_at" timestamptz not null,
        constraint "crm_quote_opportunities_pkey" primary key ("id"),
        constraint "crm_quote_opportunities_quote_request_unique" unique ("quote_request_id"),
        constraint "crm_quote_opportunities_opportunity_unique" unique ("opportunity_id"),
        constraint "crm_quote_opportunities_organization_fk" foreign key ("organization_id")
          references "organizations" ("id") on delete restrict,
        constraint "crm_quote_opportunities_opportunity_fk" foreign key ("opportunity_id")
          references "crm_opportunities" ("id") on delete set null,
        constraint "crm_quote_opportunities_state_check"
          check ("state" in ('pending', 'created', 'failed', 'skipped', 'abandoned', 'detached')),
        constraint "crm_quote_opportunities_skip_reason_check"
          check ("skip_reason" is null or "skip_reason" in ('no_currency', 'already_linked', 'field_rule', 'mode_off', 'attempts_exhausted')),
        constraint "crm_quote_opportunities_attempts_check" check ("attempts" >= 0),
        constraint "crm_quote_opportunities_created_check"
          check ("state" <> 'created' or "opportunity_id" is not null),
        constraint "crm_quote_opportunities_next_attempt_check"
          check ("state" not in ('pending', 'failed') or "next_attempt_at" is not null),
        constraint "crm_quote_opportunities_skip_reason_state_check"
          check (("state" in ('skipped', 'abandoned')) = ("skip_reason" is not null))
      );
    `);
    this.addSql(
      `create index "crm_quote_opportunities_organization_id_index" on "crm_quote_opportunities" ("organization_id");`,
    );
    this.addSql(
      `create index "crm_quote_opportunities_next_attempt_at_index" on "crm_quote_opportunities" ("next_attempt_at") where "state" in ('pending', 'failed');`,
    );
    // Serves both branches of the reconcile's due rows — never compared, and compared too long
    // ago — each as an index condition (research R-07).
    this.addSql(
      `create index "crm_quote_opportunities_reconciled_at_index" on "crm_quote_opportunities" ("reconciled_at" nulls first) where "state" = 'created';`,
    );
    // The retention purge of a terminal row's error text, asked by the sweep's probe every tick:
    // the predicate is `LAST_ERROR_EXPIRED_WHERE`'s, so the probe never scans the table.
    this.addSql(
      `create index "crm_quote_opportunities_last_error_updated_at_index" on "crm_quote_opportunities" ("updated_at") where "state" in ('skipped', 'abandoned') and "last_error" is not null;`,
    );

    // The trigger → stage mapping, platform-wide like the order-status mapping. A trigger
    // mapped to nothing has no row (FR-040).
    this.addSql(`
      create table "crm_quote_trigger_mappings" (
        "id" uuid not null default gen_random_uuid(),
        "trigger_code" varchar(64) not null,
        "opportunity_status_code" varchar(64) not null,
        "created_at" timestamptz not null,
        "updated_at" timestamptz not null,
        constraint "crm_quote_trigger_mappings_pkey" primary key ("id"),
        constraint "crm_quote_trigger_mappings_trigger_code_unique" unique ("trigger_code"),
        constraint "crm_quote_trigger_mappings_trigger_code_check"
          check ("trigger_code" ~ '^[a-z][a-z0-9_]{0,63}$'),
        constraint "crm_quote_trigger_mappings_status_fk" foreign key ("opportunity_status_code")
          references "crm_opportunity_statuses" ("code") on delete restrict
      );
    `);
    this.addSql(
      `create index "crm_quote_trigger_mappings_opportunity_status_code_index" on "crm_quote_trigger_mappings" ("opportunity_status_code");`,
    );

    // What each trigger did to an Opportunity — its history, gone with it.
    this.addSql(`
      create table "crm_quote_trigger_outcomes" (
        "id" uuid not null default gen_random_uuid(),
        "opportunity_id" uuid not null,
        "quote_request_id" uuid not null,
        "trigger_code" varchar(64) not null,
        "target_status_code" varchar(64) null,
        "outcome" varchar(16) not null,
        "detail" varchar(64) null,
        "occurred_at" timestamptz not null,
        constraint "crm_quote_trigger_outcomes_pkey" primary key ("id"),
        constraint "crm_quote_trigger_outcomes_opportunity_fk" foreign key ("opportunity_id")
          references "crm_opportunities" ("id") on delete cascade,
        constraint "crm_quote_trigger_outcomes_outcome_check"
          check ("outcome" in ('applied', 'unmapped', 'ignored_closed', 'skipped')),
        constraint "crm_quote_trigger_outcomes_detail_check"
          check (("outcome" = 'skipped') = ("detail" is not null))
      );
    `);
    this.addSql(
      `create index "crm_quote_trigger_outcomes_opportunity_occurred_at_index" on "crm_quote_trigger_outcomes" ("opportunity_id", "occurred_at");`,
    );
    // The catch-up's "already handled": one settled outcome per trigger per Opportunity.
    this.addSql(
      `create unique index "crm_quote_trigger_outcomes_opportunity_trigger_unique" on "crm_quote_trigger_outcomes" ("opportunity_id", "trigger_code") where "outcome" <> 'skipped';`,
    );

    this.addSql(`
      create table "crm_seed_marks" (
        "key" varchar(64) not null,
        "applied_at" timestamptz not null,
        "summary" jsonb not null,
        constraint "crm_seed_marks_pkey" primary key ("key")
      );
    `);

    this.addSql(`set local lock_timeout to default;`);
  }

  override async down(): Promise<void> {
    // Counted before anything is queued: a refusal changes nothing.
    const [counts] = (await this.execute(`
      select
        (select count(*) from "crm_opportunity_statuses" where "kind" = 'closed')::int as "closedStages",
        (select count(*) from "crm_opportunities" where "closed_kind" = 'closed')::int as "closedOpportunities",
        (select count(*) from "crm_opportunity_status_history" where "cause" = 'quote_trigger')::int as "quoteTriggerMoves",
        (select count(*) from "crm_quote_opportunities")::int as "pairings"
    `)) as Array<Record<'closedStages' | 'closedOpportunities' | 'quoteTriggerMoves' | 'pairings', number>>;
    const inUse = Object.entries(counts ?? {}).filter(([, count]) => count > 0);
    if (inUse.length > 0) {
      throw new Error(
        `Cannot revert quote-led mode: rows still use it (${inUse.map(([what, count]) => `${what}: ${count}`).join(', ')}). ` +
          'Move them off the closed kind and remove the quote pairings first.',
      );
    }

    // After the guard, so a refusal queues nothing; put back at the end, as in `up()`.
    this.addSql(`set local lock_timeout = '3s';`);
    this.addSql('drop table if exists "crm_seed_marks" cascade;');
    this.addSql('drop table if exists "crm_quote_trigger_outcomes" cascade;');
    this.addSql('drop table if exists "crm_quote_trigger_mappings" cascade;');
    this.addSql('drop table if exists "crm_quote_opportunities" cascade;');
    this.addSql(`
      alter table "crm_opportunity_status_history"
        drop constraint if exists "crm_opportunity_status_history_trigger_check",
        drop constraint if exists "crm_opportunity_status_history_cause_check",
        drop column if exists "cause_trigger",
        drop column if exists "cause_quote_request_id",
        add constraint "crm_opportunity_status_history_cause_check"
          check ("cause" in ('manual', 'order_status', 'system', 'created'));
    `);
    this.addSql(`
      alter table "crm_opportunity_statuses"
        drop constraint if exists "crm_opportunity_statuses_kind_check",
        add constraint "crm_opportunity_statuses_kind_check" check ("kind" in ('open', 'won', 'lost'));
    `);
    this.addSql(`
      alter table "crm_opportunities"
        drop constraint if exists "crm_opportunities_closed_kind_check",
        add constraint "crm_opportunities_closed_kind_check"
          check ("closed_kind" is null or "closed_kind" in ('won', 'lost'));
    `);
    this.addSql('drop index if exists "crm_opportunities_payer_organization_id_index";');
    this.addSql(`
      alter table "crm_opportunities"
        drop constraint if exists "crm_opportunities_payer_organization_fk",
        drop column if exists "payer_organization_id";
    `);
    this.addSql(`set local lock_timeout to default;`);
  }
}
