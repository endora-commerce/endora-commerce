import { Migration } from '@mikro-orm/migrations';

/**
 * QR codes and access counts of assets — `specs/225-asset-qr-codes/`.
 *
 *   - `asset_qr_codes`: the code a printed QR code holds, at most one per asset;
 *   - `asset_access_days`: how many times an asset was opened per day, by code and by direct link.
 *     A number and nothing about the visitor.
 *
 * Both go with their asset when it is purged. `down` drops both: every printed code stops working.
 */
export class Migration20261228T210000AssetsLibraryQrCodesAccessDays extends Migration {
  override async up(): Promise<void> {
    this.addSql(`
      create table "asset_qr_codes" (
        "asset_id" uuid not null,
        "code" varchar(16) not null,
        "created_at" timestamptz not null,
        constraint "asset_qr_codes_pkey" primary key ("asset_id"),
        constraint "asset_qr_codes_code_unique" unique ("code"),
        constraint "asset_qr_codes_asset_id_foreign"
          foreign key ("asset_id") references "assets" ("id") on delete cascade
      );
    `);
    this.addSql(`
      create table "asset_access_days" (
        "asset_id" uuid not null,
        "day" date not null,
        "kind" varchar(8) not null,
        "count" bigint not null,
        constraint "asset_access_days_pkey" primary key ("asset_id", "day", "kind"),
        constraint "asset_access_days_kind_check" check ("kind" in ('qr', 'direct')),
        constraint "asset_access_days_count_check" check ("count" > 0),
        constraint "asset_access_days_asset_id_foreign"
          foreign key ("asset_id") references "assets" ("id") on delete cascade
      );
    `);
  }

  override async down(): Promise<void> {
    this.addSql('drop table if exists "asset_access_days";');
    this.addSql('drop table if exists "asset_qr_codes";');
  }
}
