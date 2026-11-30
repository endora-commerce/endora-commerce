import { Migration } from '@mikro-orm/migrations';

/**
 * The operator form layout (`specs/193-admin-form-extensions/` FR-090,
 * `contracts/operator-form-layout.md` §1): one row per admin form and field
 * key, holding the presentation an operator set on it — per-language label,
 * help and placeholder, a position, hidden and read-only — under a `version`
 * for optimistic concurrency.
 *
 * Platform-global deployment configuration, like `custom_field_definitions`:
 * no tenant column, and no foreign key, because `form_id` and `field_key` name
 * declarations in manifests, not rows. A row on a key nobody declares any
 * longer is kept and listed as orphaned, so nothing cascades.
 *
 * The unique constraint is named, because the layout Commands answer a
 * concurrent first write of one (form, key) as a version conflict by that name.
 */
export class Migration20261128T190224CustomFieldsFormLayoutOverrides extends Migration {
  override async up(): Promise<void> {
    this.addSql(`
      create table "custom_field_form_layout_overrides" (
        "id" uuid not null,
        "form_id" text not null,
        "field_key" text not null,
        "labels" jsonb null,
        "helps" jsonb null,
        "placeholders" jsonb null,
        "section" text null,
        "before" text null,
        "after" text null,
        "hidden" boolean not null default false,
        "read_only" boolean not null default false,
        "version" integer not null default 0,
        "updated_at" timestamptz not null,
        constraint "custom_field_form_layout_overrides_pkey" primary key ("id"),
        constraint "custom_field_form_layout_overrides_position_check" check ("before" is null or "after" is null)
      );
    `);
    this.addSql(
      `alter table "custom_field_form_layout_overrides" add constraint "custom_field_form_layout_overrides_form_field_unique" unique ("form_id", "field_key");`,
    );
  }

  override async down(): Promise<void> {
    this.addSql(`drop table if exists "custom_field_form_layout_overrides";`);
  }
}
