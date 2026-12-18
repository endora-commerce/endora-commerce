import { Migration } from '@mikro-orm/migrations';

/**
 * Issue #2538 — the order's child tables reference `orders(id)`.
 *
 * | Table | Constraint | On delete |
 * | --- | --- | --- |
 * | `order_comments` | `order_comments_order_id_foreign` | cascade |
 * | `order_applied_promotions` | `order_applied_promotions_order_id_foreign` | cascade |
 *
 * Both `on update cascade`. **Cascade** because both rows describe one order
 * and mean nothing without it, as `order_items` and `order_transition_effects`
 * already do. No application path deletes an order; the demo reset deletes
 * these rows before their order, so the rule changes nothing it does.
 *
 * **Checked at commit** (`deferrable initially deferred`). The entities hold
 * the order id as a plain column, not a relation, so the unit of work does
 * not know a comment or an applied promotion must be inserted after its order
 * when both are in one flush. Deferring the check to the commit keeps such a
 * write working whatever order the inserts take; `projects_init` defers its
 * references for the same reason. Postgres still runs `cascade` at the delete
 * itself: a deferrable constraint defers only the check that the order exists.
 *
 * **Orphaned rows are kept, and nothing stops the upgrade.** Per table: with no
 * row naming a missing order, the reference is added and validated; with some,
 * it is added `not valid` — every new or changed row is checked from then on,
 * the existing orphans stay — and a `NOTICE` names the table and the count.
 * `migrate` does not print notices, so the upgrade note finds such a
 * reference by `pg_constraint.convalidated` instead.
 * The operator removes or repairs them and runs
 * `alter table "<table>" validate constraint "<constraint>"`; the 0.116.0
 * upgrade note gives the query and the statements.
 *
 * A constraint that already exists is left as it is, so a second run changes
 * nothing. `down()` drops both constraints.
 */

const REFERENCES = [
  { table: 'order_comments', constraint: 'order_comments_order_id_foreign' },
  { table: 'order_applied_promotions', constraint: 'order_applied_promotions_order_id_foreign' },
] as const;

function addReference(table: string, constraint: string): string {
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
        where not exists (select 1 from "orders" p where p."id" = c."order_id");
      alter table "${table}" add constraint "${constraint}"
        foreign key ("order_id") references "orders" ("id")
        on update cascade on delete cascade
        deferrable initially deferred not valid;
      if orphans = 0 then
        alter table "${table}" validate constraint "${constraint}";
      else
        raise notice '${table}: % row(s) name an order that does not exist; ${constraint} was added NOT VALID. Remove or repair them, then run: alter table "${table}" validate constraint "${constraint}";', orphans;
      end if;
    end
    $$;`;
}

export class Migration20261217T180424OrdersChildForeignKeys extends Migration {
  override async up(): Promise<void> {
    for (const { table, constraint } of REFERENCES) this.addSql(addReference(table, constraint));
  }

  override async down(): Promise<void> {
    for (const { table, constraint } of REFERENCES) {
      this.addSql(`alter table "${table}" drop constraint if exists "${constraint}";`);
    }
  }
}
