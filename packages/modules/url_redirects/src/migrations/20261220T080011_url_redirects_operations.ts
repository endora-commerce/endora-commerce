import { Migration } from '@mikro-orm/migrations';

/**
 * `url_redirect_operations` (`specs/213-url-redirects/data-model.md` §5b; owner ruling OD-1,
 * research R-22): one row per bulk delete of rules, written by the same `url_redirect.bulk_update`
 * Command that deletes them, holding the `revert_state` that `url_redirect.operation.undo`
 * restores. Platform-global like the rules it restores (research R-14).
 *
 * No foreign key: the rules it names are gone when the row is written, and
 * `requested_by_admin_user_id` is held by id, as `url_redirect_test_runs` holds its creator. The
 * `kind` check allows `bulk_delete` alone, so a second kind is a deliberate migration. The
 * `(expires_at)` index serves the daily purge; `(created_at desc)` the newest-first list.
 */
export class Migration20261220T080011UrlRedirectsOperations extends Migration {
  override async up(): Promise<void> {
    this.addSql(`
      create table "url_redirect_operations" (
        "id" uuid not null,
        "kind" varchar(16) not null,
        "rule_count" integer not null,
        "revert_state" jsonb not null,
        "requested_by_admin_user_id" uuid null,
        "restored_rule_ids" uuid[] not null default '{}',
        "undo_status" varchar(20) not null default 'none',
        "undone_at" timestamptz null,
        "undo_operation_id" uuid null,
        "last_conflicts" jsonb null,
        "expires_at" timestamptz not null,
        "created_at" timestamptz not null,
        constraint "url_redirect_operations_pkey" primary key ("id"),
        constraint "url_redirect_operations_kind_check" check ("kind" in ('bulk_delete')),
        constraint "url_redirect_operations_undo_status_check" check ("undo_status" in ('none', 'reverted', 'partially_reverted')),
        constraint "url_redirect_operations_rule_count_check" check ("rule_count" between 1 and 1000)
      );
    `);
    this.addSql('create index "url_redirect_operations_created_at_index" on "url_redirect_operations" ("created_at" desc);');
    this.addSql('create index "url_redirect_operations_expires_at_index" on "url_redirect_operations" ("expires_at");');
  }

  override async down(): Promise<void> {
    this.addSql('drop table if exists "url_redirect_operations" cascade;');
  }
}
