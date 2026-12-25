import { Migration } from '@mikro-orm/migrations';

/**
 * `specs/217-sitemap-index/spec.md` FR-065 (ruling of 2026-12-25) — the storefront host the channel
 * had configured when a sitemap request on another host was last seen, so that a mismatch recorded
 * while a different host was configured is no longer reported once the setting changes. One
 * nullable column, wide enough for a host and its port: a row written before it holds `null`, and is
 * reported as it was.
 */
export class Migration20261225T065651SeoSitemapHostCheckConfiguredHost extends Migration {
  override async up(): Promise<void> {
    this.addSql(`alter table "sitemap_channel_host_check" add column "mismatch_configured_host" varchar(259) null;`);
  }

  override async down(): Promise<void> {
    this.addSql(`alter table "sitemap_channel_host_check" drop column "mismatch_configured_host";`);
  }
}
