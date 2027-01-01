import { Migration } from '@mikro-orm/migrations';

/**
 * Issue #2538 — the return case's child tables reference `return_cases(id)`.
 *
 * | Table | Constraint | On delete |
 * | --- | --- | --- |
 * | `return_case_comments` | `return_case_comments_return_case_id_foreign` | cascade |
 * | `return_case_items` | `return_case_items_return_case_id_foreign` | cascade |
 * | `return_shipments` | `return_shipments_return_case_id_foreign` | cascade |
 * | `refunds` | `refunds_return_case_id_foreign` | restrict |
 *
 * All `on update cascade`. **Cascade** for the comments, lines and shipments:
 * they are parts of one case and mean nothing without it, as
 * `return_withdrawal_statements` already is. **Restrict** for `refunds`: a
 * refund is the record of money settled, so deleting its case is refused
 * rather than removing the refund with it. No application path deletes a
 * return case (an organization merge re-points cases, an erasure clears their
 * personal data and keeps them); the demo reset deletes refunds and the other
 * rows before their case, and asks first when there are refunds; a hard
 * uninstall reverts this migration before the one that drops the tables.
 *
 * **Checked at commit** (`deferrable initially deferred`). The entities hold
 * the case id as a plain column, not a relation, so the unit of work does not
 * know a line or a comment must be inserted after its case, and filing a case
 * writes both in one flush. Deferring the check to the commit keeps that
 * write as it is; `projects_init` defers its references for the same reason.
 * Postgres still runs `cascade` and `restrict` at the delete itself: a
 * deferrable constraint defers only the check that the case exists.
 *
 * **Orphaned rows are kept, and nothing stops the upgrade.** Per table: with no
 * row naming a missing case, the reference is added and validated; with some,
 * it is added `not valid` — every new or changed row is checked from then on,
 * the existing orphans stay — and a `NOTICE` names the table and the count.
 * `migrate` does not print notices, so the upgrade note finds such a
 * reference by `pg_constraint.convalidated` instead.
 * The operator removes or repairs them and runs
 * `alter table "<table>" validate constraint "<constraint>"`; the 0.116.0
 * upgrade note gives the query and the statements.
 *
 * A constraint that already exists is left as it is, so a second run changes
 * nothing. `down()` drops all four constraints.
 */

const REFERENCES = [
  { table: 'return_case_comments', constraint: 'return_case_comments_return_case_id_foreign', onDelete: 'cascade' },
  { table: 'return_case_items', constraint: 'return_case_items_return_case_id_foreign', onDelete: 'cascade' },
  { table: 'return_shipments', constraint: 'return_shipments_return_case_id_foreign', onDelete: 'cascade' },
  { table: 'refunds', constraint: 'refunds_return_case_id_foreign', onDelete: 'restrict' },
] as const;

function addReference(table: string, constraint: string, onDelete: 'cascade' | 'restrict'): string {
  return `
    do $$
    declare orphans bigint;
    begin
      if exists (
        select 1 from pg_constraint where conrelid = '"${table}"'::regclass and conname = '${constraint}'
      ) then
        return;
      end if;
      select count(*) into orphans
        from "${table}" c
        where not exists (select 1 from "return_cases" p where p."id" = c."return_case_id");
      alter table "${table}" add constraint "${constraint}"
        foreign key ("return_case_id") references "return_cases" ("id")
        on update cascade on delete ${onDelete}
        deferrable initially deferred not valid;
      if orphans = 0 then
        alter table "${table}" validate constraint "${constraint}";
      else
        raise notice '${table}: % row(s) name a return case that does not exist; ${constraint} was added NOT VALID. Remove or repair them, then run: alter table "${table}" validate constraint "${constraint}";', orphans;
      end if;
    end
    $$;`;
}

export class Migration20261217T180428ReturnsChildForeignKeys extends Migration {
  override async up(): Promise<void> {
    for (const { table, constraint, onDelete } of REFERENCES) {
      this.addSql(addReference(table, constraint, onDelete));
    }
  }

  override async down(): Promise<void> {
    for (const { table, constraint } of REFERENCES) {
      this.addSql(`alter table "${table}" drop constraint if exists "${constraint}";`);
    }
  }
}
