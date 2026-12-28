import { Migration } from '@mikro-orm/migrations';

/**
 * Issue #3585 — the version of the redaction rules that last erased an
 * anonymized account's history. `customers`' retention sweep writes it once a
 * redaction has succeeded, and takes up again every anonymized account whose
 * version is below the current one, so a change of the rules reaches the
 * accounts anonymized before it.
 *
 * `null` means never, or before versioning: every account anonymized before
 * this column existed starts there and is taken up by the sweep. No backfill
 * and no index: the sweep's own question already reads this table once a day,
 * and a new index would hold a lock on a table every sign-in writes.
 */
export class Migration20261228T081830CustomerAccountsHistoryRedactionVersion extends Migration {
  override async up(): Promise<void> {
    this.addSql(`alter table "customer_accounts" add column "history_redaction_version" smallint null;`);
  }

  override async down(): Promise<void> {
    this.addSql(`alter table "customer_accounts" drop column "history_redaction_version";`);
  }
}
