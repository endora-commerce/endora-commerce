import { Migration } from '@mikro-orm/migrations';

/**
 * Issue #2695 — the two references `returns_child_foreign_keys` (#2538) left out.
 *
 * | Table | Column | References | Constraint | On delete | Checked |
 * | --- | --- | --- | --- | --- | --- |
 * | `return_case_attachments` | `return_case_id` | `return_cases(id)` | `return_case_attachments_return_case_id_foreign` | restrict | at commit |
 * | `return_cases` | `order_id` | `orders(id)` | `return_cases_order_id_foreign` | restrict | at once |
 *
 * Both `on update cascade`.
 *
 * **Restrict.** Each attachment row stands for a stored file, so deleting a
 * case is refused while it has attachments: whoever deletes a case removes its
 * attachments, and their files, first, as the demo reset already does. A return
 * case records what was sent back against an order, so deleting an order that
 * has one is refused too, as it is for the payments, invoices and shipments
 * that reference `orders`.
 *
 * **Not `set null`.** For an attachment it would break
 * `return_case_attachments_pending_check` (a row with no case must carry an
 * expiry), and a row that did pass would look like an unclaimed upload with no
 * expiry the sweep could act on, so it would never be removed. For `order_id`,
 * null means an off-platform complaint: `set null` would turn a case against a
 * platform order into one, and break `return_cases_off_platform_kind_check`
 * and `return_cases_off_platform_purchase_date_check`.
 *
 * **Not `cascade`.** For an attachment, the database would remove the row and
 * leave its file behind with nothing pointing at it. For `order_id`, deleting
 * an order would remove return cases, and through #2538's cascades their lines,
 * comments and shipments, from another module's data without that module
 * taking part.
 *
 * **The attachment reference is checked at commit** (`deferrable initially
 * deferred`). Filing a case (`return_case.create`) claims the buyer's pending
 * uploads in the same flush that inserts the case, and the entities hold the
 * case id as a plain column, so the unit of work does not know to insert the
 * case first. Postgres still runs `restrict` at the delete itself: a deferrable
 * constraint defers only the check that the case exists. **`order_id` is
 * checked at once**, like the payments, invoices and shipments references into
 * `orders`: the order always exists before a case is filed against it.
 *
 * `returns` declares `orders` in its manifest `dependencies`, so this runs after
 * the `orders` table exists and adds no edge to the module graph. A hard
 * uninstall of `returns` reverts this migration, and with it both references,
 * before the one that drops the tables.
 *
 * **Orphaned rows are kept, and nothing stops the upgrade.** Both columns are
 * nullable and a null is not an orphan: a pending upload has no case yet, an
 * off-platform complaint has no order. So only a non-null value naming a
 * missing row is counted. Per reference: with no orphan, it is added and
 * validated; with some, it is added `not valid` — every new or changed row is
 * checked from then on, the existing orphans stay — and a `NOTICE` names the
 * table and the count. `migrate` does not print notices, so the upgrade note
 * finds such a reference by `pg_constraint.convalidated` instead. The operator
 * removes or repairs the rows and runs
 * `alter table "<table>" validate constraint "<constraint>"`; the 0.116.0
 * upgrade note gives the queries and the statements.
 *
 * A constraint that already exists is left as it is, so a second run changes
 * nothing. `down()` drops both constraints.
 */

/**
 * Each reference's `add constraint` clause is spelled out in full rather than
 * assembled, so the statement reads as it runs and the static foreign-key graph
 * (`backend/test/helpers/fk-graph.ts`) sees the `returns` → `orders` edge.
 */
interface Reference {
  readonly table: string;
  readonly column: string;
  readonly parent: string;
  readonly constraint: string;
  readonly add: string;
}

const REFERENCES: readonly Reference[] = [
  {
    table: 'return_case_attachments',
    column: 'return_case_id',
    parent: 'return_cases',
    constraint: 'return_case_attachments_return_case_id_foreign',
    add: `alter table "return_case_attachments" add constraint "return_case_attachments_return_case_id_foreign"
        foreign key ("return_case_id") references "return_cases" ("id")
        on update cascade on delete restrict deferrable initially deferred not valid;`,
  },
  {
    table: 'return_cases',
    column: 'order_id',
    parent: 'orders',
    constraint: 'return_cases_order_id_foreign',
    add: `alter table "return_cases" add constraint "return_cases_order_id_foreign"
        foreign key ("order_id") references "orders" ("id")
        on update cascade on delete restrict not valid;`,
  },
];

function addReference({ table, column, parent, constraint, add }: Reference): string {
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
        where c."${column}" is not null
          and not exists (select 1 from "${parent}" p where p."id" = c."${column}");
      ${add}
      if orphans = 0 then
        alter table "${table}" validate constraint "${constraint}";
      else
        raise notice '${table}: % row(s) name a ${parent} row that does not exist; ${constraint} was added NOT VALID. Remove or repair them, then run: alter table "${table}" validate constraint "${constraint}";', orphans;
      end if;
    end
    $$;`;
}

export class Migration20261217T193830ReturnsCaseAttachmentAndOrderForeignKeys extends Migration {
  override async up(): Promise<void> {
    for (const reference of REFERENCES) {
      this.addSql(addReference(reference));
    }
  }

  override async down(): Promise<void> {
    for (const { table, constraint } of REFERENCES) {
      this.addSql(`alter table "${table}" drop constraint if exists "${constraint}";`);
    }
  }
}
