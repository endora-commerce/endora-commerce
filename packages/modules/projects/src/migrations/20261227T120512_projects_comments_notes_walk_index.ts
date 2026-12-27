import { Migration } from '@mikro-orm/migrations';

/**
 * Issue #1931 — an index for `projectReadPort.listNotes`, which walks the notes of every
 * project in the order of `created_at, id`. Without it each page scanned and sorted
 * the whole table. Partial, because the walk never lists a deleted note.
 *
 * Migrations run in one transaction, so the build cannot be `concurrently`: writes to
 * the table wait for it. A shop with very many comments may build it beforehand, and
 * `if not exists` then makes this a no-op:
 *
 *     create index concurrently if not exists "project_comments_kind_created_at_id_index"
 *       on "project_comments" ("kind", "created_at", "id") where "deleted_at" is null;
 */
export class Migration20261227T120512ProjectsCommentsNotesWalkIndex extends Migration {
  override async up(): Promise<void> {
    this.addSql(
      `create index if not exists "project_comments_kind_created_at_id_index" on "project_comments" ("kind", "created_at", "id") where "deleted_at" is null;`,
    );
  }

  override async down(): Promise<void> {
    this.addSql(`drop index if exists "project_comments_kind_created_at_id_index";`);
  }
}
