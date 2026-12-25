import { Migration } from '@mikro-orm/migrations';

/**
 * Links and tokens are not kept in the delivery log: rows written before this
 * version lose what the senders no longer put there.
 *
 * - The link in `context` of a verification e-mail, a request to join a company
 *   and an invitation. The other keys stay.
 * - The token in `message_id` of a newsletter confirmation, replaced by the
 *   digest the sender now writes for the same link.
 *
 * Two plain updates, no batches: the migrations of one run share a transaction,
 * so batches would release nothing earlier. Only the matching rows are locked,
 * found through the index on `kind`; sending and logging go on meanwhile.
 * Idempotent. `down()` is a no-op: what was removed cannot be put back.
 */
export class Migration20261225T223301EmailDeliveryLogLinks extends Migration {
  override async up(): Promise<void> {
    this.addSql(`
      update "email_deliveries"
         set "context" = "context" - 'verifyUrl' - 'confirmUrl' - 'acceptUrl'
       where "kind" in (
               'email_verification',
               'customer_email_verification',
               'organization_join_request_email_confirmation',
               'organization_invitation'
             )
         and coalesce("context" -> 'verifyUrl', "context" -> 'confirmUrl', "context" -> 'acceptUrl') is not null;
    `);
    this.addSql(`
      update "email_deliveries"
         set "message_id" = 'newsletter-confirm-' ||
               encode(sha256(convert_to(substr("message_id", length('newsletter-confirm-') + 1), 'UTF8')), 'hex')
       where "kind" = 'newsletter_confirmation'
         and "message_id" like 'newsletter-confirm-%.%';
    `);
  }

  override async down(): Promise<void> {
    // Intentionally empty: see the doc comment.
  }
}
