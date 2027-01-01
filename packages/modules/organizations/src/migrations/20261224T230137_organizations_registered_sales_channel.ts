import { Migration } from '@mikro-orm/migrations';

/**
 * The sales channel a company registered on (issue #3107). The channels it is
 * connected to do not say which one that was: an operator adds and removes them.
 *
 * No foreign key: it records where the company registered and neither holds the
 * channel nor is cleared with it. The id of a deleted channel reads as a channel
 * the company is not connected to, so its e-mails use the default one.
 *
 * Not backfilled: nothing recorded it for the companies already registered.
 */
export class Migration20261224T230137OrganizationsRegisteredSalesChannel extends Migration {
  override async up(): Promise<void> {
    this.addSql('alter table "organizations" add column "registered_sales_channel_id" uuid null;');
  }

  override async down(): Promise<void> {
    this.addSql('alter table "organizations" drop column if exists "registered_sales_channel_id";');
  }
}
