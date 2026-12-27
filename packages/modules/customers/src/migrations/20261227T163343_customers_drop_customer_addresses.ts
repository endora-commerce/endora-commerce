import { Migration } from '@mikro-orm/migrations';

/**
 * `specs/173-b2c-address-book-merge/` release 2 (FR-016, OD-12 as amended by
 * OD-13) — drops the retired personal address book, `customer_addresses`.
 *
 * Release 1 (0.110.0) retired the book and shipped a one-time job that moves an
 * individual's rows into their personal Organization's book and erases every
 * other row. This drop is safe only once that job has finished, so `up()`
 * **refuses while any live row is left** — a row the job refused
 * (`merge_refusal` set) included — names both counts and the upgrade note, and
 * removes nothing. The counts are read before anything is queued, so a refusal
 * leaves the table, its rows and the migration's pending state exactly as they
 * were, and the error is what the migration output shows.
 *
 * Soft-deleted rows do not block it: the job has processed them (moved or
 * erased), and the retention sweep blanked the rest. An installation whose
 * table holds no live row, or has no table at all, proceeds.
 *
 * The upgrade runs every pending migration in one transaction
 * (`allOrNothing`), so a refusal also takes back every migration of the same
 * run applied before it: the database is left as the previous release had it,
 * and that release can be started on it again.
 *
 * It reads and drops only this module's own table (`check:module-boundary`),
 * and without `cascade`: no core table refers to it, and a view or key a
 * deployment built on it stops the upgrade rather than disappearing with it.
 *
 * `down()` re-creates the table empty, in its release-1 shape — the init
 * migration's columns and indexes plus the retirement columns. The rows are not
 * recoverable.
 */
const CUSTOMER_ADDRESSES_UPGRADE_NOTE =
  'docs/docs/upgrading-an-instance/0.118.0.md#personal-address-book-removed-2';

export class Migration20261227T163343CustomersDropCustomerAddresses extends Migration {
  override async up(): Promise<void> {
    // Counted before anything is queued: a refusal changes nothing.
    const [present] = (await this.execute(
      `select to_regclass('customer_addresses') is not null as "present"`,
    )) as Array<{ present: boolean }>;
    if (present?.present) {
      const [counts] = (await this.execute(
        `select count(*) filter (where "merge_refusal" is null)::int as "unprocessed",
                count(*) filter (where "merge_refusal" is not null)::int as "refused"
           from "customer_addresses"
          where "deleted_at" is null`,
      )) as Array<{ unprocessed: number; refused: number }>;
      const unprocessed = counts?.unprocessed ?? 0;
      const refused = counts?.refused ?? 0;
      if (unprocessed + refused > 0) {
        throw new Error(
          `customers: refusing to drop "customer_addresses": ${unprocessed} live row(s) not yet processed ` +
            `by the personal address book retirement job and ${refused} live row(s) it refused remain. ` +
            'Nothing was changed. Upgrade through a release from 0.110.0 to 0.117.0 with the "customers" ' +
            'module switched on until the job has finished, decide about every refused row, then upgrade ' +
            `to 0.118.0. See "Personal address book removed (release 2 of 2)" in ${CUSTOMER_ADDRESSES_UPGRADE_NOTE}.`,
        );
      }
    }
    this.addSql('drop table if exists "customer_addresses";');
  }

  override async down(): Promise<void> {
    this.addSql(`
      create table if not exists "customer_addresses" (
        "id" uuid not null,
        "customer_account_id" uuid not null,
        "kind" varchar(16) not null,
        "recipient_name" varchar(160) not null,
        "street" varchar(255) not null,
        "city" varchar(120) not null,
        "postal_code" varchar(20) not null,
        "country" varchar(2) not null,
        "phone" varchar(32) null,
        "is_default" boolean not null default false,
        "created_at" timestamptz not null,
        "updated_at" timestamptz not null,
        "deleted_at" timestamptz null,
        "merged_into_address_id" uuid null,
        "merged_at" timestamptz null,
        "merge_refusal" varchar(64) null,
        constraint "customer_addresses_pkey" primary key ("id"),
        constraint "customer_addresses_customer_fk" foreign key ("customer_account_id")
          references "customer_accounts" ("id") on delete cascade
      );
    `);
    this.addSql(
      'create index if not exists "customer_addresses_customer_account_id_index" on "customer_addresses" ("customer_account_id");',
    );
    this.addSql('create index if not exists "customer_addresses_kind_index" on "customer_addresses" ("kind");');
    this.addSql(
      `create unique index if not exists "customer_addresses_one_default_per_kind" on "customer_addresses" ("customer_account_id", "kind") where "is_default" = true and "deleted_at" is null;`,
    );
    this.addSql(
      `create index if not exists "customer_addresses_retirement_pending_index" on "customer_addresses" ("customer_account_id") where "deleted_at" is null and "merge_refusal" is null;`,
    );
  }
}
