import { Migration } from '@mikro-orm/migrations';

/**
 * A bell entry may name the module that wrote it
 * (`specs/212-staff-announcements/` data-model §5, research R-6/R-7).
 *
 * `source_module_id` — the writer's module id. An entry that carries one is
 * shown, counted and bulk-marked only while that module is effectively present,
 * so a module that is switched off leaves no trace in the bell and its entries
 * come back, unread, when it is switched back on. Nullable with no default and
 * nothing is backfilled: every existing row reads `null` and is shown exactly
 * as before.
 *
 * Two indexes serve the subject methods of the record port:
 * `(subject_type, subject_id)` for removing or marking read every entry about
 * one subject, and `(target_admin_user_id, subject_type)` for removing one
 * person's entries of a subject type (an erasure).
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
export class Migration20261214T142419AdminNotificationsSourceModule extends Migration {
  override async up(): Promise<void> {
    this.addSql(`
      alter table "admin_notifications"
        add column "source_module_id" varchar(64) null;
    `);
    this.addSql(`
      create index "admin_notifications_subject_idx"
        on "admin_notifications" ("subject_type", "subject_id");
    `);
    this.addSql(`
      create index "admin_notifications_target_subject_type_idx"
        on "admin_notifications" ("target_admin_user_id", "subject_type");
    `);
  }

  override async down(): Promise<void> {
    this.addSql(`drop index if exists "admin_notifications_target_subject_type_idx";`);
    this.addSql(`drop index if exists "admin_notifications_subject_idx";`);
    this.addSql(`
      alter table "admin_notifications"
        drop column if exists "source_module_id";
    `);
  }
}
