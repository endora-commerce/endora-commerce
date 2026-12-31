import { Migration } from '@mikro-orm/migrations';

/**
 * Issue #3869 — the name an operator gave a module's setting group, beside the
 * declared one: every boot writes the declared name back over `name`, so a
 * rename kept there lasted until the next restart. `null` is "not renamed".
 *
 * Registration is a regeneration: run
 * `pnpm --filter backend run composer:generate` and commit the result. An
 * unregistered migration does not run, and the round-trip guard fails the
 * build for it.
 *
 * This stamp orders this migration against its own module's migrations and
 * against nothing else. What puts it after another module's table is that
 * module appearing in this one's manifest `dependencies` — declare it if
 * this migration references a table it owns.
 */
export class Migration20261231T114116CoreSettingGroupCustomName extends Migration {
  override async up(): Promise<void> {
    this.addSql(`alter table "setting_groups" add column "custom_name" varchar(200) null;`);
  }

  override async down(): Promise<void> {
    this.addSql(`alter table "setting_groups" drop column "custom_name";`);
  }
}
