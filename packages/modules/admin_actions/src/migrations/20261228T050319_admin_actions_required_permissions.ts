import { Migration } from '@mikro-orm/migrations';

/**
 * Issue #3451 — a palette action may be offered to any one of several codes, so
 * `module_actions.required_permission` (one code) becomes `required_permissions`,
 * a jsonb list of codes. `null` stays the one ungated value; a gated row keeps
 * its code as a one-element list. The boot reconcile rewrites every row from the
 * manifests afterwards, so an action that now lists two codes carries both from
 * the first start on this version.
 */
export class Migration20261228T050319AdminActionsRequiredPermissions extends Migration {
  override async up(): Promise<void> {
    this.addSql(`alter table "module_actions" add column if not exists "required_permissions" jsonb null;`);
    this.addSql(
      `update "module_actions" set "required_permissions" = jsonb_build_array("required_permission") ` +
        `where "required_permission" is not null;`,
    );
    this.addSql(`alter table "module_actions" drop column if exists "required_permission";`);
  }

  /**
   * Restores the single column from each list's **first** code. Every other code
   * a list held is lost: the action is then offered to holders of that first
   * code only, until a release that reads lists runs again.
   */
  override async down(): Promise<void> {
    this.addSql(`alter table "module_actions" add column if not exists "required_permission" varchar(64) null;`);
    this.addSql(
      `update "module_actions" set "required_permission" = "required_permissions"->>0 ` +
        `where jsonb_typeof("required_permissions") = 'array';`,
    );
    this.addSql(`alter table "module_actions" drop column if exists "required_permissions";`);
  }
}
