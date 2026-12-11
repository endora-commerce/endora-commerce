import { Migration } from '@mikro-orm/migrations';

/**
 * The translations editor — spec 206, WP-3 (`data-model.md`).
 *
 *   - `translation_overrides.base_forms_at_save` — the text an override
 *     inherited at its scope when it was saved (or last reviewed), beside
 *     `base_hash`. The editor serves it as `previousBase` for a `base_changed`
 *     override; the audit trail is never read back for it. Rows saved before
 *     this migration have none (`null`).
 *   - `translation_override_revision` replaces `translation_overrides_revision_seq`.
 *     A sequence advances outside the transaction that calls `nextval`, so a
 *     snapshot could read a revision whose rows were not yet committed and keep
 *     the old rows under the new revision. One counter row, bumped by
 *     `update … returning` inside the writing transaction, commits with the
 *     rows; a snapshot reads the counter and the rows in one statement, so it
 *     sees both or neither. Seeded from the sequence it replaces.
 */
export class Migration20261210T060732I18nTranslationOverrideEditor extends Migration {
  override async up(): Promise<void> {
    this.addSql(`alter table "translation_overrides" add column if not exists "base_forms_at_save" jsonb null;`);

    this.addSql(`
      create table if not exists "translation_override_revision" (
        "id" smallint not null,
        "value" bigint not null default 0,
        constraint "translation_override_revision_pkey" primary key ("id"),
        constraint "translation_override_revision_single_row" check ("id" = 1),
        constraint "translation_override_revision_value_check" check ("value" >= 0)
      );
    `);
    this.addSql(`
      insert into "translation_override_revision" ("id", "value")
      select 1, case when "is_called" then "last_value" else 0 end from "translation_overrides_revision_seq"
      on conflict ("id") do nothing;
    `);
    this.addSql(`insert into "translation_override_revision" ("id", "value") values (1, 0) on conflict ("id") do nothing;`);
    this.addSql(`drop sequence if exists "translation_overrides_revision_seq";`);
  }

  override async down(): Promise<void> {
    this.addSql(`create sequence if not exists "translation_overrides_revision_seq" as bigint;`);
    this.addSql(`
      select setval('translation_overrides_revision_seq', "value", true)
      from "translation_override_revision" where "id" = 1 and "value" > 0;
    `);
    this.addSql(`drop table if exists "translation_override_revision";`);
    this.addSql(`alter table "translation_overrides" drop column if exists "base_forms_at_save";`);
  }
}
