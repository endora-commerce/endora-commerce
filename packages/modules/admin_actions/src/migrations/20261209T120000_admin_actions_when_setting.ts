import { Migration } from '@mikro-orm/migrations';

/**
 * `specs/203-quote-led-crm/` T057 — a manifest action's `whenSetting` (`{ code, equals }`), so
 * the palette hides an action while a surface flag does not have the value it asks for. The
 * boot reconcile rewrites every row, so an upgraded installation carries the condition from its
 * first start on this version.
 */
export class Migration20261209T120000AdminActionsWhenSetting extends Migration {
  override async up(): Promise<void> {
    this.addSql(`alter table "module_actions" add column if not exists "when_setting" jsonb null;`);
  }

  override async down(): Promise<void> {
    this.addSql(`alter table "module_actions" drop column if exists "when_setting";`);
  }
}
