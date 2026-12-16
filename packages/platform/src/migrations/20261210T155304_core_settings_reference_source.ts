import { Migration } from '@mikro-orm/migrations';

/**
 * Reference settings (`specs/208-quote-line-editing/` Q-11, owner decision
 * Q-17): two nullable columns on `settings`, upserted by the reconciler from
 * the manifest entry's `referenceSource` / `referenceFilter`.
 *
 * A `string` or `string_list` setting that declares a `referenceSource`
 * (`<module>.<kind>`, e.g. `catalog.attribute`) holds keys of that source's
 * records, and the admin edits it through the source module's picker. No value
 * type is added: the `setting_value_type` enum is untouched.
 *
 * Rolling this migration back requires rolling the code back too: the
 * `Setting` entity and the reconciler's insert name both columns. No database
 * check ties either column to `value_type`; the manifest schema's refine is the
 * only guard.
 */
export class Migration20261210T155304CoreSettingsReferenceSource extends Migration {
  override async up(): Promise<void> {
    this.addSql(`
      alter table "settings"
        add column "reference_source" varchar(64) null,
        add column "reference_filter" varchar(64) null;
    `);
  }

  override async down(): Promise<void> {
    this.addSql(`
      alter table "settings"
        drop column "reference_source",
        drop column "reference_filter";
    `);
  }
}
