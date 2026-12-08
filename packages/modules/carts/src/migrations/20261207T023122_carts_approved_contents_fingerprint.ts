import { Migration } from '@mikro-orm/migrations';

/**
 * What a cart's approval covers: `approved_contents_fingerprint` is the
 * fingerprint of the basket's lines (product, variant, quantity, unit price)
 * and its payer when it was approved (`cart-approval-contents.ts`). Placement
 * orders an `approved` basket only while the basket still answers it.
 *
 * A basket approved before this column existed has no fingerprint, so nothing
 * says which contents its approval covered. Such a basket — still `active` or
 * `abandoned`, so still orderable — goes back to `pending`, the state a change
 * to an approved basket moves it to, and its approver approves it again. The
 * move is recorded on the cart's own history as `approval_resubmission_required`
 * by the system, with the reason in its metadata. A completed or rejected cart
 * keeps its history as it is.
 *
 * `down()` drops the column; the baskets moved back to `pending` stay there.
 */
export class Migration20261207T023122CartsApprovedContentsFingerprint extends Migration {
  override async up(): Promise<void> {
    this.addSql(`
      alter table "carts"
        add column "approved_contents_fingerprint" varchar(64) null;
    `);
    this.addSql(`
      with "moved" as (
        update "carts"
           set "approval_status" = 'pending',
               "submitted_for_approval_at" = now()
         where "approval_status" = 'approved'
           and "approved_contents_fingerprint" is null
           and "status" in ('active', 'abandoned')
        returning "id"
      )
      insert into "cart_audit_entries"
        ("id", "cart_id", "occurred_at", "actor_type", "action", "from_state", "to_state", "metadata")
      select gen_random_uuid(), "id", now(), 'system', 'approval_resubmission_required', 'approved', 'pending',
             '{"reason":"approved_contents_not_recorded"}'::jsonb
        from "moved";
    `);
  }

  override async down(): Promise<void> {
    this.addSql(`
      alter table "carts"
        drop column if exists "approved_contents_fingerprint";
    `);
  }
}
