import { Migration } from '@mikro-orm/migrations';

/**
 * The base-document chain (`specs/219-quote-base-document/` data-model §1–§4, research R-03,
 * R-12).
 *
 * - `quote_requests.base_quote_request_id` — the quote this one is based on; `on delete set
 *   null`. Set at insert and never updated by application code. Same Organization is the
 *   create Command's rule, not a constraint.
 * - `quote_requests.base_quote_on_share` — `close` or `keep_open`: what this quote's share does
 *   to its base. No check ties it to a base: `set null` on a deleted base would violate one and
 *   block the delete.
 * - `quote_requests.superseded_at` — when the quote became `Superseded`.
 * - `quote_requests_base_idx` on `(base_quote_request_id, created_at desc)`, partial: the
 *   derived list, the "has derived quotes" guard and the foreign key's own lookup.
 * - `quote_requests_status_check` gains `Superseded`; `qre_event_type_check` gains `superseded`.
 * - Backfill of earlier *Submit again*: the source id recorded in a quote's `re-submitted` or
 *   `created` event payload, when it is a well-formed uuid naming another existing quote of the
 *   same Organization. `version` and `updated_at` are not written.
 *
 * **Order matters.** The event scan runs first, under ordinary read locks, into a temporary
 * table. Then every `alter` takes its exclusive lock, and the update reads only the temporary
 * table. A second pass, after the last `alter`, links quotes submitted between the scan and the
 * lock: it reads the events of the unlinked quotes created since a day before the scan, through
 * `qre_rfq_created_idx`. A submission writes its quote and its event in one transaction, the
 * quote first, so once the `alter` holds `quote_requests` every such transaction has ended or is
 * waiting, and under `read committed` the second pass sees all that ended.
 *
 * **The two widened checks are re-added `not valid` and stay so.** Each accepts everything the
 * old, validated one accepted, so no stored row can break it, and PostgreSQL still enforces a
 * `not valid` check on every new or changed row. Validating would scan both tables under the
 * `access exclusive` lock the migrator holds until its single transaction commits — and
 * `quote_request_events` grows with every action on a quote. Nothing in the platform reads the
 * flag; a later migration of this module may validate them, and none is owed.
 *
 * **`lock_timeout` is 3 s.** A busy table fails the migration fast, and nothing is changed: the
 * migrator's one transaction rolls back. Run it again when the table is quiet. Every API and
 * worker process of the previous release must be stopped first: it would write resubmits with no
 * link, and it cannot read a `Superseded` quote. The setting is put back at the end.
 *
 * `down()` refuses, before it changes anything, while a `Superseded` quote or a `superseded`
 * event exists, and names both counts. Otherwise it drops the index, the checks and the columns
 * — **the links are lost** — and restores the narrower checks, validated.
 */

const UUID_PATTERN = '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';

const STATUSES_BEFORE = `'Created from admin','Pending','Canceled','Approved','Completed','Expired'`;

const EVENT_TYPES_BEFORE = `'created','submitted','modified','approved','canceled','expired',
  'completed','customer-accepted-revision','customer-rejected-revision',
  're-submitted','note-added','pdf-sent','custom-field-carry-skipped','shared',
  'parties-changed','parties-filled'`;

/**
 * One row per quote: the source its recorded events name, of the same Organization, not itself.
 * A `re-submitted` event wins over `created`, then the earliest. `events` is the event rows read.
 */
function pairsFrom(events: string): string {
  return `
    with recorded as (
      select e."quote_request_id", e."event_type", e."created_at", e."id",
             case when e."payload" ->> 'sourceRfqId' ~* '${UUID_PATTERN}'
                  then (e."payload" ->> 'sourceRfqId')::uuid end as "source_id"
        from ${events}
    )
    select distinct on (r."quote_request_id") r."quote_request_id", s."id" as "source_id"
      from recorded r
      join "quote_requests" q on q."id" = r."quote_request_id"
      join "quote_requests" s on s."id" = r."source_id" and s."organization_id" = q."organization_id"
     where s."id" <> q."id"
     order by r."quote_request_id", (r."event_type" = 're-submitted') desc, r."created_at", r."id"`;
}

/** Links each quote of `pairs` that has none yet, to a source still of its Organization. */
function applyPairs(pairs: string): string {
  return `
    update "quote_requests" q
       set "base_quote_request_id" = p."source_id"
      from ${pairs} p
     where q."id" = p."quote_request_id"
       and q."base_quote_request_id" is null
       and exists (select 1 from "quote_requests" s
                    where s."id" = p."source_id" and s."organization_id" = q."organization_id");`;
}

export class Migration20261216T084045QuoteRequestsBaseQuoteChain extends Migration {
  override async up(): Promise<void> {
    // 1. A busy table fails fast; nothing is changed.
    this.addSql(`set local lock_timeout = '3s';`);

    // 2. The start, then the search, under ordinary read locks.
    this.addSql(
      `create temporary table "base_quote_scan" on commit drop as select clock_timestamp() as "started_at";`,
    );
    this.addSql(
      `create temporary table "base_quote_pairs" on commit drop as ${pairsFrom(
        `"quote_request_events" e where e."event_type" in ('created', 're-submitted')`,
      )};`,
    );

    // 3. `quote_requests` first: the columns, the foreign key, the two new checks, the widened status check.
    this.addSql(`
      alter table "quote_requests"
        add column "base_quote_request_id" uuid null,
        add column "base_quote_on_share" varchar(16) null,
        add column "superseded_at" timestamptz null,
        add constraint "quote_requests_base_quote_request_fk" foreign key ("base_quote_request_id")
          references "quote_requests" ("id") on delete set null,
        add constraint "quote_requests_base_not_self_check" check ("base_quote_request_id" <> "id"),
        add constraint "quote_requests_base_on_share_check"
          check ("base_quote_on_share" is null or "base_quote_on_share" in ('close', 'keep_open')),
        drop constraint "quote_requests_status_check",
        add constraint "quote_requests_status_check"
          check ("status" in (${STATUSES_BEFORE}, 'Superseded')) not valid;
    `);
    this.addSql(`
      create index "quote_requests_base_idx" on "quote_requests" ("base_quote_request_id", "created_at" desc)
        where "base_quote_request_id" is not null;
    `);

    // 4. The events' widened type check.
    this.addSql(`
      alter table "quote_request_events"
        drop constraint "qre_event_type_check",
        add constraint "qre_event_type_check"
          check ("event_type" in (${EVENT_TYPES_BEFORE}, 'superseded')) not valid;
    `);

    // 5. Apply from the temporary table: no read of `quote_request_events` under the locks.
    this.addSql(applyPairs(`"base_quote_pairs"`));

    // 6. The second pass, after the last `alter`: quotes written since the search, by index.
    this.addSql(
      applyPairs(`(${pairsFrom(`"quote_requests" n
          join "quote_request_events" e on e."quote_request_id" = n."id"
         where n."base_quote_request_id" is null
           and n."created_at" >= (select "started_at" from "base_quote_scan") - interval '1 day'
           and e."event_type" in ('created', 're-submitted')`)})`),
    );

    this.addSql(`set local lock_timeout to default;`);
  }

  override async down(): Promise<void> {
    // Counted before anything is queued: a refusal changes nothing.
    const [counts] = (await this.execute(`
      select
        (select count(*) from "quote_requests" where "status" = 'Superseded')::int as "supersededQuotes",
        (select count(*) from "quote_request_events" where "event_type" = 'superseded')::int as "supersededEvents"
    `)) as Array<Record<'supersededQuotes' | 'supersededEvents', number>>;
    const inUse = Object.entries(counts ?? {}).filter(([, count]) => count > 0);
    if (inUse.length > 0) {
      throw new Error(
        `Cannot revert the base-document chain: rows still use the Superseded status ` +
          `(${inUse.map(([what, count]) => `${what}: ${count}`).join(', ')}). Roll the code forward instead.`,
      );
    }

    this.addSql(`set local lock_timeout = '3s';`);
    this.addSql(`
      alter table "quote_request_events"
        drop constraint "qre_event_type_check",
        add constraint "qre_event_type_check" check ("event_type" in (${EVENT_TYPES_BEFORE}));
    `);
    this.addSql(`drop index if exists "quote_requests_base_idx";`);
    this.addSql(`
      alter table "quote_requests"
        drop constraint "quote_requests_status_check",
        add constraint "quote_requests_status_check" check ("status" in (${STATUSES_BEFORE})),
        drop constraint if exists "quote_requests_base_on_share_check",
        drop constraint if exists "quote_requests_base_not_self_check",
        drop constraint if exists "quote_requests_base_quote_request_fk",
        drop column if exists "superseded_at",
        drop column if exists "base_quote_on_share",
        drop column if exists "base_quote_request_id";
    `);
    this.addSql(`set local lock_timeout to default;`);
  }
}
