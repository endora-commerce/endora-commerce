import { Migration } from '@mikro-orm/migrations';

/**
 * Issue #2702 — the two line references #2538 and #2695 left out.
 *
 * | Table | Column | References | Constraint | On delete | Checked |
 * | --- | --- | --- | --- | --- | --- |
 * | `return_case_items` | `order_item_id` | `order_items(id)` | `return_case_items_order_item_id_foreign` | restrict | at once |
 * | `return_case_attachments` | `return_case_item_id` | `return_case_items(id)` | `return_case_attachments_return_case_item_id_foreign` | set null | at commit |
 *
 * Both `on update cascade`.
 *
 * **Restrict for the order line.** A return line records which order line
 * came back, and its refund is computed from that line, so deleting an order
 * line a return line names is refused, as it already is for the stock
 * allocations that reference `order_items`. No application path deletes or
 * replaces an order line: an order is never edited line by line after it is
 * placed, and deleting an order (whose lines go with it through
 * `order_items_order_fk`) is already refused while a return case names it
 * (`return_cases_order_id_foreign`). Not `set null`: null means a line of a
 * case without a platform order, so it would turn a platform return line into
 * one. Not `cascade`: deleting an order line would remove return lines, and
 * their refund amounts, from another module's data without that module taking
 * part.
 *
 * **Set null for the attachment's line.** An attachment belongs to its case;
 * the line is an optional detail of which item the file shows, and null is
 * the ordinary state of a file sent for the whole case. So when a line goes,
 * the attachment stays on its case and stops naming the line. Nothing in the
 * application deletes a return line on its own: a line goes only with its case
 * (`return_case_items_return_case_id_foreign`, cascade), and a case with
 * attachments cannot be deleted (`return_case_attachments_return_case_id_foreign`,
 * restrict); the demo reset deletes a case's attachments before its lines.
 * Not `restrict`: it would make a line undeletable for a detail of a row that
 * belongs elsewhere. Not `cascade`: the database would remove the row and
 * leave its stored file behind with nothing pointing at it.
 *
 * **The attachment reference is checked at commit** (`deferrable initially
 * deferred`). Filing a case (`return_case.create`) claims the buyer's pending
 * uploads and records each one's line in the same flush that inserts the
 * lines, and the entities hold the line id as a plain column, so the unit of
 * work does not know to insert the line first. Postgres still runs `set null`
 * at the delete itself. **The order line reference is checked at once**, like
 * `return_cases_order_id_foreign`: the order line always exists before a
 * return line names it.
 *
 * `returns` declares `orders` in its manifest `dependencies`, so this runs after
 * the `order_items` table exists and adds no edge to the module graph. A hard
 * uninstall of `returns` reverts this migration, and with it both references,
 * before the one that drops the tables.
 *
 * **Orphaned rows are kept, and nothing stops the upgrade.** Both columns are
 * nullable and a null is not an orphan: a line of a case without a platform
 * order names no order line, a file of the whole case names no line. So only
 * a non-null value naming a missing row is counted. Per reference: with no
 * orphan, it is added and validated; with some, it is added `not valid` —
 * every new or changed row is checked from then on, the existing orphans
 * stay — and a `NOTICE` names the table and the count. `migrate` does not
 * print notices, so the upgrade note finds such a reference by
 * `pg_constraint.convalidated` instead. The operator removes or repairs the
 * rows and runs `alter table "<table>" validate constraint "<constraint>"`;
 * the 0.116.0 upgrade note gives the queries and the statements.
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
    table: 'return_case_items',
    column: 'order_item_id',
    parent: 'order_items',
    constraint: 'return_case_items_order_item_id_foreign',
    add: `alter table "return_case_items" add constraint "return_case_items_order_item_id_foreign"
        foreign key ("order_item_id") references "order_items" ("id")
        on update cascade on delete restrict not valid;`,
  },
  {
    table: 'return_case_attachments',
    column: 'return_case_item_id',
    parent: 'return_case_items',
    constraint: 'return_case_attachments_return_case_item_id_foreign',
    add: `alter table "return_case_attachments" add constraint "return_case_attachments_return_case_item_id_foreign"
        foreign key ("return_case_item_id") references "return_case_items" ("id")
        on update cascade on delete set null deferrable initially deferred not valid;`,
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

export class Migration20261218T200247ReturnsLineForeignKeys extends Migration {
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
