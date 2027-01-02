import { Migration } from '@mikro-orm/migrations';

/**
 * Issue #3964 — a palette action may be offered only to an administrator who
 * sees every customer: `module_actions.audience`, the manifest action's
 * `audience` (`'all-customers'`), `null` for an action offered by permission
 * alone. Text rather than a database enum, so a value a newer release writes is
 * read as unknown and hides its action instead of failing the read. Every
 * existing row is `null`, which is today's behaviour; the boot reconcile writes
 * the value from the manifests afterwards.
 */
export class Migration20270101T143157AdminActionsAudience extends Migration {
  override async up(): Promise<void> {
    this.addSql(`alter table "module_actions" add column if not exists "audience" varchar(32) null;`);
  }

  /** Drops the column: every action is then offered by permission alone again. */
  override async down(): Promise<void> {
    this.addSql(`alter table "module_actions" drop column if exists "audience";`);
  }
}
