import { Migration } from '@mikro-orm/migrations';

/**
 * `specs/202-product-visibility-rules/` FR-108, data-model §3 — the fencing epoch of the
 * website-rule membership pass. Every pass that takes the pass lock bumps it on a connection of its
 * own; every membership batch of the pass reads it `for share` first and writes nothing once a newer
 * pass has bumped it, so a pass whose lock lapsed mid-pass (its holder connection was ended) cannot
 * write after the newer one.
 *
 * One row, seeded `(1, 0)`. A missing row fails every pass closed: no test reset and no clean-up of
 * website-rule data deletes it. Not tenant-scoped (a platform-wide pass, as
 * `website_rule_stale_products`). Down drops the table, after which passes fail closed until it is
 * migrated up again.
 */
export class Migration20261211T133311ProductVisibilityRulesWebsiteRulePassEpochs extends Migration {
  override async up(): Promise<void> {
    this.addSql(`
      create table "website_rule_pass_epochs" (
        "id" smallint not null,
        "epoch" bigint not null,
        constraint "website_rule_pass_epochs_pkey" primary key ("id"),
        constraint "website_rule_pass_epochs_id_check" check ("id" = 1)
      );
    `);
    this.addSql(`insert into "website_rule_pass_epochs" ("id", "epoch") values (1, 0) on conflict ("id") do nothing;`);
  }

  override async down(): Promise<void> {
    this.addSql(`drop table if exists "website_rule_pass_epochs";`);
  }
}
