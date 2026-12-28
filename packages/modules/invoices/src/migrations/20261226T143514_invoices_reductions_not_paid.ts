import { Migration } from '@mikro-orm/migrations';

/**
 * Issue #3306 — a correction that lowers the amount and was recorded as paid in full reads unpaid
 * again. The platform issues every correction with `paid_total` 0 and a total from 0 up, the amount
 * it takes off the invoice; the only code that wrote `paid_total` on one afterwards was the
 * accounting vendor's "paid" message, which stamped the whole total. An imported correction keeps
 * the amount its own system gave it, and a row holding any other amount is left alone.
 *
 * `updated_at` stays: the document was not edited. `down()` changes nothing, because the cleared
 * value was wrong and which rows held it is not stored.
 */
export class Migration20261226T143514InvoicesReductionsNotPaid extends Migration {
  override async up(): Promise<void> {
    const cleared = (await this.execute(`
      update "invoices" set "paid_total" = 0
       where "kind" = 'correction' and "origin" = 'platform'
         and "total" > 0 and "paid_total" = "total"
      returning "id";
    `)) as Array<{ id: string }>;
    console.warn(`invoices: ${cleared.length} correction(s) that lower the amount are no longer recorded as paid (#3306)`);
  }

  override async down(): Promise<void> {
    // Nothing to undo: see above.
  }
}
