import { Migration } from '@mikro-orm/migrations';

/**
 * The code of the integration that asked for a write, on the audit row
 * (issue #2672).
 *
 * Adds a nullable `caller_source varchar(64)` to `audit_log_entries`. A Command
 * an aggregate port runs used to record its caller's `source` code inside the
 * after-state, where it replaced a field of the record that is also called
 * `source`. The Command Bus now writes the code here, beside the actor columns
 * and the request id, from `Command.callerSource`.
 *
 * No backfill: an entry written before this column keeps the code, where it has
 * one, as `stateAfter.source`, and nothing can tell that apart from a record's
 * own `source` after the fact; rewriting it would also break the append-only
 * log. No index: nothing filters on it. `if not exists` / `if exists` keep a
 * re-run harmless; `down` drops the column and every code in it.
 *
 * Registration is a regeneration: run
 * `pnpm --filter backend run composer:generate` and commit the result. An
 * unregistered migration does not run, and the round-trip guard fails the
 * build for it.
 *
 * This stamp orders this migration against its own module's migrations and
 * against nothing else. It references no table another module owns.
 */
export class Migration20261217T194428CoreAuditCallerSource extends Migration {
  override async up(): Promise<void> {
    this.addSql(`alter table "audit_log_entries" add column if not exists "caller_source" varchar(64) null;`);
  }

  override async down(): Promise<void> {
    this.addSql(`alter table "audit_log_entries" drop column if exists "caller_source";`);
  }
}
