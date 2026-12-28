import { Migration } from '@mikro-orm/migrations';

/**
 * Stalled opportunities (`specs/224-crm-stalled-opportunities/` data-model.md §1 – §3).
 *
 * 1. Three nullable columns on `crm_opportunity_statuses`: the idle threshold
 *    (`stall_threshold_days`, 1 – 365 24-hour periods), the moment it took its current value
 *    (`stall_threshold_set_at`, set exactly when the threshold is) and the win probability
 *    (`win_probability`, 0 – 100 per cent). The threshold and the probability are refused on a
 *    status that is not `open`. Every existing row has none, so the checks are created valid.
 * 2. The stall facts, `crm_opportunity_stalls`: one row per stay that became stalled, unique on
 *    the history row that began the stay, gone with its Opportunity and with its stay. Empty,
 *    so its constraints are created valid.
 * 3. A defensive backfill (owner ruling on OQ-4): an Opportunity with no status history row is
 *    given one `created` row at its `created_at`, so its current stay has a start and an
 *    identity. No writer of this module can produce such an Opportunity — the history table was
 *    born with the opportunities table and every writer records a first row — so the expected
 *    count is zero; `where not exists` keeps a re-run from inserting anything.
 * 4. The current stay's index on `crm_opportunity_status_history`: `(opportunity_id, changed_at
 *    desc, id desc) include (to_status_code)` — the latest row of one Opportunity in the
 *    definition's own order (`domain/opportunity-stall.ts`, `currentStayLateralSql`), read from
 *    the index alone. Every stalled condition reads it once per Opportunity row its read reaches;
 *    with only `(opportunity_id, changed_at)` each read sorted the rows on `id` and visited the
 *    table, which at 50 000 opportunities made the planner price a stalled list or board high
 *    enough to compile it first. Built inside the migration's transaction, as every index of the
 *    module is.
 *
 * `down()` drops the index, the table — its facts are lost — and the three columns. The
 * backfilled history rows stay: they are true statements of where the Opportunity began.
 */
export class Migration20261227T170946CrmOpportunityStalls extends Migration {
  override async up(): Promise<void> {
    this.addSql(`set local lock_timeout = '3s';`);

    // --- 1. The threshold and the probability on a status ------------------
    this.addSql(`
      alter table "crm_opportunity_statuses"
        add column "stall_threshold_days" integer null,
        add column "stall_threshold_set_at" timestamptz null,
        add column "win_probability" smallint null,
        add constraint "crm_opportunity_statuses_stall_threshold_days_check"
          check ("stall_threshold_days" between 1 and 365),
        add constraint "crm_opportunity_statuses_stall_threshold_open_check"
          check ("kind" = 'open' or "stall_threshold_days" is null),
        add constraint "crm_opportunity_statuses_stall_threshold_set_at_check"
          check (("stall_threshold_days" is null) = ("stall_threshold_set_at" is null)),
        add constraint "crm_opportunity_statuses_win_probability_check"
          check ("win_probability" between 0 and 100),
        add constraint "crm_opportunity_statuses_win_probability_open_check"
          check ("kind" = 'open' or "win_probability" is null);
    `);

    // --- 2. The stall facts ------------------------------------------------
    this.addSql(`
      create table "crm_opportunity_stalls" (
        "id" uuid not null,
        "opportunity_id" uuid not null,
        "status_history_id" uuid not null,
        "status_code" varchar(64) not null,
        "entered_at" timestamptz not null,
        "threshold_days" integer not null,
        "crossed_at" timestamptz not null,
        "recorded_at" timestamptz not null,
        "origin" varchar(8) not null,
        "assigned_admin_user_id" uuid null,
        "currency" varchar(3) not null,
        "value" numeric(14,2) null,
        "win_probability" smallint null,
        "alert_state" varchar(16) not null,
        "alert_admin_user_id" uuid null,
        "alert_handled_at" timestamptz null,
        constraint "crm_opportunity_stalls_pkey" primary key ("id"),
        constraint "crm_opportunity_stalls_stay_unique" unique ("status_history_id"),
        constraint "crm_opportunity_stalls_opportunity_fk" foreign key ("opportunity_id")
          references "crm_opportunities" ("id") on delete cascade,
        constraint "crm_opportunity_stalls_history_fk" foreign key ("status_history_id")
          references "crm_opportunity_status_history" ("id") on delete cascade,
        constraint "crm_opportunity_stalls_origin_check" check ("origin" in ('crossed', 'baseline', 'late')),
        constraint "crm_opportunity_stalls_alert_state_check" check ("alert_state" in
          ('pending', 'sending', 'bell', 'digest', 'no_recipient', 'not_present', 'ended', 'interrupted', 'silent')),
        constraint "crm_opportunity_stalls_silent_check" check (("origin" = 'crossed') = ("alert_state" <> 'silent')),
        constraint "crm_opportunity_stalls_threshold_check" check ("threshold_days" between 1 and 365),
        constraint "crm_opportunity_stalls_probability_check" check ("win_probability" between 0 and 100)
      );
    `);
    this.addSql(
      `create index "crm_opportunity_stalls_opportunity_id_index" on "crm_opportunity_stalls" ("opportunity_id");`,
    );
    this.addSql(`create index "crm_opportunity_stalls_recorded_at_index" on "crm_opportunity_stalls" ("recorded_at");`);
    this.addSql(
      `create index "crm_opportunity_stalls_open_alerts_index" on "crm_opportunity_stalls" ("alert_handled_at") where "alert_state" in ('pending', 'sending');`,
    );

    // --- 3. A first history row for any Opportunity without one ------------
    this.addSql(`
      insert into "crm_opportunity_status_history"
        ("id", "opportunity_id", "from_status_code", "to_status_code", "changed_at", "cause")
      select gen_random_uuid(), o."id", null, o."status_code", o."created_at", 'created'
        from "crm_opportunities" o
       where not exists (select 1 from "crm_opportunity_status_history" h where h."opportunity_id" = o."id");
    `);

    // --- 4. The current stay, from one index --------------------------------
    this.addSql(
      `create index "crm_opportunity_status_history_current_stay_index" on "crm_opportunity_status_history" ("opportunity_id", "changed_at" desc, "id" desc) include ("to_status_code");`,
    );

    this.addSql(`set local lock_timeout to default;`);
  }

  override async down(): Promise<void> {
    this.addSql(`set local lock_timeout = '3s';`);
    this.addSql(`drop index if exists "crm_opportunity_status_history_current_stay_index";`);
    this.addSql(`drop table if exists "crm_opportunity_stalls";`);
    this.addSql(`
      alter table "crm_opportunity_statuses"
        drop constraint if exists "crm_opportunity_statuses_win_probability_open_check",
        drop constraint if exists "crm_opportunity_statuses_win_probability_check",
        drop constraint if exists "crm_opportunity_statuses_stall_threshold_set_at_check",
        drop constraint if exists "crm_opportunity_statuses_stall_threshold_open_check",
        drop constraint if exists "crm_opportunity_statuses_stall_threshold_days_check",
        drop column if exists "win_probability",
        drop column if exists "stall_threshold_set_at",
        drop column if exists "stall_threshold_days";
    `);
    this.addSql(`set local lock_timeout to default;`);
  }
}
