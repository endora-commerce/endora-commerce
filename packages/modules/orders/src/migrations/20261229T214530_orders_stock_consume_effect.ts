import { Migration } from '@mikro-orm/migrations';

/**
 * Issue #3841 — the sold pieces of an order leave the stock when the order is sent.
 *
 *  - `order_transition_effects` gains the effect `stock.consume` and its reason `order_sent`: the
 *    follow-up an order's first entry into a sent status owes. The effect and the reason are
 *    closed sets held by check constraints, as `ORDER_TRANSITION_EFFECTS` is in the contract.
 *  - `orders.sent_at` is the moment the platform first saw the order sent, stamped once by the
 *    `order.status_transition` Command and never rewritten. It is what keeps "going back from
 *    sent changes nothing" true: an order sent, put on hold and cancelled still gives nothing back.
 *    It is not backfilled here: an order sent before this release keeps `null` until a
 *    transition sees it sent, and the guide says so.
 *
 * `down()` deletes the rows carrying the new values before it restores the old checks, so the
 * rollback does not fail on them.
 *
 * Own tables only (`module-migrations.md` item 4a). Idempotent.
 */
export class Migration20261229T214530OrdersStockConsumeEffect extends Migration {
  override async up(): Promise<void> {
    this.addSql('alter table "order_transition_effects" drop constraint if exists "order_transition_effects_effect_check";');
    this.addSql(`
      alter table "order_transition_effects" add constraint "order_transition_effects_effect_check"
        check ("effect" in ('stock.release', 'credit.release', 'stock.consume'));
    `);
    this.addSql('alter table "order_transition_effects" drop constraint if exists "order_transition_effects_reason_check";');
    this.addSql(`
      alter table "order_transition_effects" add constraint "order_transition_effects_reason_check"
        check ("reason" in ('order_cancelled', 'invoice_paid', 'order_sent'));
    `);
    this.addSql('alter table "orders" add column if not exists "sent_at" timestamptz null;');
  }

  override async down(): Promise<void> {
    this.addSql('alter table "orders" drop column if exists "sent_at";');
    this.addSql(
      `delete from "order_transition_effects" where "effect" = 'stock.consume' or "reason" = 'order_sent';`,
    );
    this.addSql('alter table "order_transition_effects" drop constraint if exists "order_transition_effects_reason_check";');
    this.addSql(`
      alter table "order_transition_effects" add constraint "order_transition_effects_reason_check"
        check ("reason" in ('order_cancelled', 'invoice_paid'));
    `);
    this.addSql('alter table "order_transition_effects" drop constraint if exists "order_transition_effects_effect_check";');
    this.addSql(`
      alter table "order_transition_effects" add constraint "order_transition_effects_effect_check"
        check ("effect" in ('stock.release', 'credit.release'));
    `);
  }
}
