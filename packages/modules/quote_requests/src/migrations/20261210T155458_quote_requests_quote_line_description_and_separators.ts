import { Migration } from '@mikro-orm/migrations';

/**
 * `specs/208-quote-line-editing/` (data-model §1.1–§1.4) — the representative's
 * line description and the quote's separator rows.
 *
 * - `quote_request_items.line_description` — the representative's text,
 *   separate from the customer's `line_note`; at most 2000 characters. No
 *   backfill and no index: it is never filtered on.
 * - `quote_request_separators` — a titled heading row before the
 *   `line_index`-th product line of its section (`group_id`, `null` =
 *   ungrouped), several at one slot ordered by `ordinal`. A table of its own,
 *   never a line, so no reader of `quote_request_items` (conversion, totals,
 *   the share refusal, ports) can mistake one for a product line (R-2). The
 *   quote cascades; a deleted group leaves its separators ungrouped (`set
 *   null`, served by the `group_id` index). No unique index on the slot:
 *   ordinals are rewritten as a set under the quote's row lock (F4).
 * - `quote_request_revisions.separators_snapshot` — the separators as the
 *   revision recorded them; `null` = recorded before this migration.
 *
 * `down()` drops everything, in reverse: separator rows and descriptions are lost.
 */
export class Migration20261210T155458QuoteRequestsQuoteLineDescriptionAndSeparators extends Migration {
  override async up(): Promise<void> {
    this.addSql(`alter table "quote_request_items" add column "line_description" text null;`);
    this.addSql(
      `alter table "quote_request_items" add constraint "quote_request_items_line_description_length"
         check ("line_description" is null or char_length("line_description") <= 2000);`,
    );
    this.addSql(
      `create table "quote_request_separators" (
         "id" uuid not null,
         "quote_request_id" uuid not null,
         "group_id" uuid null,
         "line_index" int not null default 0,
         "ordinal" int not null default 0,
         "title" varchar(120) not null,
         "created_at" timestamptz not null,
         "updated_at" timestamptz not null,
         constraint "quote_request_separators_pkey" primary key ("id"),
         constraint "quote_request_separators_quote_request_fk"
           foreign key ("quote_request_id") references "quote_requests" ("id") on delete cascade,
         constraint "quote_request_separators_group_fk"
           foreign key ("group_id") references "quote_request_item_groups" ("id") on delete set null,
         constraint "quote_request_separators_line_index_check" check ("line_index" >= 0),
         constraint "quote_request_separators_ordinal_check" check ("ordinal" >= 0),
         constraint "quote_request_separators_title_check" check (char_length(btrim("title")) between 1 and 120)
       );`,
    );
    this.addSql(
      `create index "quote_request_separators_quote_request_id_index" on "quote_request_separators" ("quote_request_id");`,
    );
    this.addSql(`create index "quote_request_separators_group_id_index" on "quote_request_separators" ("group_id");`);
    this.addSql(`alter table "quote_request_revisions" add column "separators_snapshot" jsonb null;`);
  }

  override async down(): Promise<void> {
    this.addSql(`alter table "quote_request_revisions" drop column "separators_snapshot";`);
    this.addSql(`drop index "quote_request_separators_group_id_index";`);
    this.addSql(`drop index "quote_request_separators_quote_request_id_index";`);
    this.addSql(`drop table "quote_request_separators";`);
    this.addSql(`alter table "quote_request_items" drop constraint "quote_request_items_line_description_length";`);
    this.addSql(`alter table "quote_request_items" drop column "line_description";`);
  }
}
