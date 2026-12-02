import { Migration } from '@mikro-orm/migrations';

/**
 * `specs/191-membership-join-requests/` WP-5 — `decided_by_kind` was
 * `varchar(16)`, too short for one of its own four values,
 * `organization_administrator` (26 characters): the first decision by a
 * company administrator failed with `value too long`. Widened to 32 like the
 * table's other code columns; the check constraint is unchanged. `down`
 * narrows it again and refuses while a row holds the longer value.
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
export class Migration20261201T154728OrganizationsJoinRequestDeciderKindLength extends Migration {
  override async up(): Promise<void> {
    this.addSql(`alter table "organization_join_requests" alter column "decided_by_kind" type varchar(32);`);
  }

  override async down(): Promise<void> {
    this.addSql(`alter table "organization_join_requests" alter column "decided_by_kind" type varchar(16);`);
  }
}
