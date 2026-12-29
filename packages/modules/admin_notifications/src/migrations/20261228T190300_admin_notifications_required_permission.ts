import { Migration } from '@mikro-orm/migrations';

/**
 * A bell entry for the administrators who hold a permission (issue #2909).
 *
 * `required_permission` — the code a reader must hold, asked at every read.
 * Nullable with no default and nothing is backfilled: every existing entry
 * reads `null` and is seen by whoever saw it before. Only an `all_admins` entry
 * may name one, and only with the module that wrote it, so that a module that
 * is off notifies nobody.
 *
 * `down()` deletes the entries that name a permission: without the column they
 * would be shown to every administrator with `admin:read`.
 */
export class Migration20261228T190300AdminNotificationsRequiredPermission extends Migration {
  override async up(): Promise<void> {
    this.addSql(`
      alter table "admin_notifications"
        add column "required_permission" varchar(128) null,
        add constraint "admin_notifications_required_permission_check"
          check (
            "required_permission" is null
            or ("audience" = 'all_admins' and "source_module_id" is not null)
          );
    `);
  }

  override async down(): Promise<void> {
    this.addSql(`delete from "admin_notifications" where "required_permission" is not null;`);
    this.addSql(`
      alter table "admin_notifications"
        drop constraint if exists "admin_notifications_required_permission_check",
        drop column if exists "required_permission";
    `);
  }
}
