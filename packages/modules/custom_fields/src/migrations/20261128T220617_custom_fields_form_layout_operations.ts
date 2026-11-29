import { Migration } from '@mikro-orm/migrations';

/**
 * The operator form layout's undo and versions (`specs/193-admin-form-extensions/`
 * D-300.43, `contracts/operator-form-layout.md` §1).
 *
 * - `custom_field_form_layout_operations` holds one row per `set` or `reset`
 *   that changed something: its revert state (`RevertRecord[]`, one per
 *   changed row, `before` / `after` as `{ version, content }`), which
 *   `custom_fields.form_layout.undo` restores, and the undo's outcome.
 *   Platform-global, as the rows it reverts, and referencing nothing:
 *   `form_id` names a declaration. Its revert records are keyed by the row's
 *   `id`; it also names who asked (`requested_by_admin_user_id`) and links the
 *   undo's own audited action (`undo_operation_id`), as
 *   `catalog_bulk_operations` does. Kept with no time limit.
 * - `custom_field_form_layout_version_seq` is the one sequence every row
 *   version is taken from, so a version is never reused — not by a row deleted
 *   and created again — and no stored row reads `0`, which `set` keeps for
 *   "no row". `version` becomes a `bigint` with no default, and the sequence
 *   starts above every version already stored.
 */
export class Migration20261128T220617CustomFieldsFormLayoutOperations extends Migration {
  override async up(): Promise<void> {
    this.addSql(`create sequence "custom_field_form_layout_version_seq" as bigint start with 1;`);
    this.addSql(
      `select setval('custom_field_form_layout_version_seq', greatest((select coalesce(max("version"), 0) from "custom_field_form_layout_overrides"), 1), (select count(*) > 0 from "custom_field_form_layout_overrides"));`,
    );
    this.addSql(`alter table "custom_field_form_layout_overrides" alter column "version" drop default;`);
    this.addSql(`alter table "custom_field_form_layout_overrides" alter column "version" type bigint;`);
    this.addSql(`
      create table "custom_field_form_layout_operations" (
        "id" uuid not null,
        "form_id" text not null,
        "action" text not null,
        "revert_state" jsonb not null,
        "requested_by_admin_user_id" uuid null,
        "undo_status" text not null default 'none',
        "undone_at" timestamptz null,
        "undo_operation_id" uuid null,
        "created_at" timestamptz not null,
        constraint "custom_field_form_layout_operations_pkey" primary key ("id"),
        constraint "custom_field_form_layout_operations_action_check" check ("action" in ('set', 'reset')),
        constraint "custom_field_form_layout_operations_undo_status_check" check ("undo_status" in ('none', 'reverted', 'partially_reverted'))
      );
    `);
    this.addSql(
      `create index "custom_field_form_layout_operations_form_id_index" on "custom_field_form_layout_operations" ("form_id");`,
    );
  }

  override async down(): Promise<void> {
    this.addSql(`drop table if exists "custom_field_form_layout_operations";`);
    this.addSql(`alter table "custom_field_form_layout_overrides" alter column "version" type integer;`);
    this.addSql(`alter table "custom_field_form_layout_overrides" alter column "version" set default 0;`);
    this.addSql(`drop sequence if exists "custom_field_form_layout_version_seq";`);
  }
}
