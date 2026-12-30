import { Migration } from '@mikro-orm/migrations';

/**
 * A text custom field can be marked as a web address
 * (`specs/223-project-value-and-parties/` data-model §1, FR-044). Every
 * existing definition reads `false`; `true` is allowed only with the `text`
 * value type, a rule the module's apply functions hold rather than the table.
 *
 * Stored values are untouched in both directions: the mark changes how a value
 * is drawn and which changed values are accepted, never what a record holds.
 * `custom_field_definitions` is a platform-global table (no tenant column) and
 * the column references no other module's table.
 */
export class Migration20261223T094848CustomFieldsDefinitionWebAddress extends Migration {
  override async up(): Promise<void> {
    this.addSql(
      `alter table "custom_field_definitions" add column "web_address" boolean not null default false;`,
    );
  }

  override async down(): Promise<void> {
    this.addSql(`alter table "custom_field_definitions" drop column "web_address";`);
  }
}
