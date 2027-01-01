import { Migration } from '@mikro-orm/migrations';

/**
 * Issue #3955 — `customers.deletion_retention_days` is this module's setting now, as the anonymization it
 * governs is. The row keeps its code and every stored value; only its owner changes. Without that the boot
 * reconciler refuses the code as another module's. It moves the row to its new group itself.
 *
 * `settings` is the platform's table, which a module's migration may write
 * (`specs/conventions/module-migrations.md` item 4a, R2's kernel exclusion).
 */
export class Migration20270101T033010CustomerAccountsOwnsDeletionRetention extends Migration {
  override async up(): Promise<void> {
    this.addSql(
      `update "settings" set "owner_module" = 'customer_accounts', "updated_at" = now() ` +
        `where "code" = 'customers.deletion_retention_days' and "owner_module" = 'customers';`,
    );
  }

  override async down(): Promise<void> {
    this.addSql(
      `update "settings" set "owner_module" = 'customers', "updated_at" = now() ` +
        `where "code" = 'customers.deletion_retention_days' and "owner_module" = 'customer_accounts';`,
    );
  }
}
