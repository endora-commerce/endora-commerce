import { Migration } from '@mikro-orm/migrations';

/**
 * Issue #3966 — how the erasure passes of the modules ended, for the modules screen: one row for each
 * pass that has ended a run, which the run itself writes. A row of a pass that no longer exists stays and is
 * ignored. It names no account and holds no error text.
 *
 * No foreign key to `module_registrations`: a soft uninstall keeps the registration, and the row goes with both
 * kinds (`ModuleLifecycleOrchestrator.uninstall`).
 */
export class Migration20270101T132151CoreErasurePassRuns extends Migration {
  override async up(): Promise<void> {
    this.addSql(`create table "erasure_pass_runs" (
      "module_id" varchar(80) not null,
      "pass_id" varchar(80) not null,
      "completed_at" timestamptz null,
      "failed_at" timestamptz null,
      constraint "erasure_pass_runs_pkey" primary key ("module_id", "pass_id")
    );`);
  }

  override async down(): Promise<void> {
    this.addSql(`drop table "erasure_pass_runs";`);
  }
}
