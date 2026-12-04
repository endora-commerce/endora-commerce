import { Migration } from '@mikro-orm/migrations';

/**
 * A quote request's payer and its document currency
 * (`specs/199-quote-request-parties/`, data-model §1–§3, research R-03, R-04,
 * R-08).
 *
 * - `payer_organization_id` — the Organization that pays; `null` while it is
 *   still to be picked. A plain uuid with no foreign key, exactly as
 *   `organization_id` (the branch) is: the two follow an Organization merge
 *   the same way, through `quote_request.merge_reassign`. Indexed for the list's
 *   payer filter.
 * - `payer_fixed_at` — when the payer was fixed (the share, or the first
 *   operator response); `null` = open. Set here for a shared quote an operator
 *   already answered: one an operator created, one no longer `Pending`, or one
 *   with a `modified` event an administrator wrote — a customer's own edit also
 *   writes `modified`, and it is not an answer. Unshared drafts stay open
 *   (data-model I-4).
 * - `currency` — the document currency, written once at creation. Backfilled
 *   from the first line's currency (by `position`, ties by creation and id),
 *   upper-cased, else the row's channel's default currency, else the
 *   system-default channel's (at most one row: the partial unique index
 *   `sales_channels_one_system_default`), else {@link LEGACY_LINE_CURRENCY}
 *   (data-model §3, tier 4); `not null` after. `sales_channels` is the kernel's
 *   table, read only.
 *
 * The two backfills are one statement, so the table is rewritten once.
 * - `qre_event_type_check` gains `parties-changed` and `parties-filled`.
 *
 * The payer itself is not filled here: that needs the payer links of the
 * switchable `related_payers` and a history entry per quote, so it is the
 * `parties-fill` CLI's (research R-08).
 *
 * `down()` drops the three columns and restores the fourteen event types of
 * the sharing migration; it fails while a `parties-*` event row exists — as
 * narrowing any check must.
 */
/**
 * The module's legacy line currency (`backend/services/line-currency.ts`
 * `LEGACY_LINE_CURRENCY`), frozen here as a migration's values must be: what
 * every line was stored with before issue #303, and the last backfill tier for
 * a row with no line on an instance with no channel at all.
 */
const LEGACY_LINE_CURRENCY = 'PLN';

const BEFORE = `'created','submitted','modified','approved','canceled','expired',
  'completed','customer-accepted-revision','customer-rejected-revision',
  're-submitted','note-added','pdf-sent','custom-field-carry-skipped','shared'`;

export class Migration20261202T082402QuoteRequestsQuoteRequestParties extends Migration {
  override async up(): Promise<void> {
    this.addSql(
      `alter table "quote_requests"
         add column "payer_organization_id" uuid null,
         add column "payer_fixed_at" timestamptz null,
         add column "currency" char(3) null;`,
    );
    this.addSql(
      `update "quote_requests" q set
         "currency" = upper(coalesce(
           (select i."line_currency" from "quote_request_items" i
             where i."quote_request_id" = q."id"
             order by i."position", i."created_at", i."id" limit 1),
           (select c."default_currency" from "sales_channels" c where c."id" = q."sales_channel_id"),
           (select c."default_currency" from "sales_channels" c where c."system_default" = true limit 1),
           '${LEGACY_LINE_CURRENCY}')),
         "payer_fixed_at" = case
           when q."shared_with_customer" = true
             and (q."created_by_admin_user_id" is not null
               or q."status" <> 'Pending'
               or exists (select 1 from "quote_request_events" e
                           where e."quote_request_id" = q."id"
                             and e."event_type" = 'modified'
                             and e."actor_admin_user_id" is not null))
           then now()
         end;`,
    );
    this.addSql(`alter table "quote_requests" alter column "currency" set not null;`);
    this.addSql(
      `create index "quote_requests_payer_organization_id_index" on "quote_requests" ("payer_organization_id");`,
    );
    this.addSql(`alter table "quote_request_events" drop constraint "qre_event_type_check";`);
    this.addSql(
      `alter table "quote_request_events" add constraint "qre_event_type_check"
         check ("event_type" in (${BEFORE}, 'parties-changed', 'parties-filled'));`,
    );
  }

  override async down(): Promise<void> {
    this.addSql(`alter table "quote_request_events" drop constraint "qre_event_type_check";`);
    this.addSql(
      `alter table "quote_request_events" add constraint "qre_event_type_check" check ("event_type" in (${BEFORE}));`,
    );
    this.addSql(`drop index if exists "quote_requests_payer_organization_id_index";`);
    this.addSql(
      `alter table "quote_requests"
         drop column "payer_organization_id",
         drop column "payer_fixed_at",
         drop column "currency";`,
    );
  }
}
