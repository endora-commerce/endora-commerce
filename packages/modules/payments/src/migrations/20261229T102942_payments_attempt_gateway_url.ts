import { Migration } from '@mikro-orm/migrations';

/**
 * `payments.gateway_url`: where the gateway takes an open attempt's payment, so a buyer who left
 * that page can be sent back to it. Empty for the attempts already there, whose address was
 * never kept, and for every attempt that is over.
 */
export class Migration20261229T102942PaymentsAttemptGatewayUrl extends Migration {
  override async up(): Promise<void> {
    this.addSql(`alter table "payments" add column "gateway_url" text null;`);
  }

  override async down(): Promise<void> {
    this.addSql(`alter table "payments" drop column "gateway_url";`);
  }
}
