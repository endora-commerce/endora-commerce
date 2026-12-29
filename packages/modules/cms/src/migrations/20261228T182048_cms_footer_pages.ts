import { Migration } from '@mikro-orm/migrations';

/**
 * The CMS pages each sales channel's footer links to (issue #3044): at most one row per channel, and
 * none until the operator saves a choice. `support_page_ids` null keeps the storefront's default links;
 * an empty array links no page.
 *
 * `sales_channel_id` is no foreign key, as in `cms_brand_tokens`: channels are the kernel's, and the
 * row of a deleted channel is never read.
 */
export class Migration20261228T182048CmsFooterPages extends Migration {
  override async up(): Promise<void> {
    this.addSql(`
      create table if not exists "cms_footer_pages" (
        "sales_channel_id" uuid not null,
        "support_page_ids" jsonb null,
        "legal_page_ids" jsonb not null,
        "version" integer not null default 1,
        "updated_at" timestamptz not null default now(),
        constraint "cms_footer_pages_pkey" primary key ("sales_channel_id")
      );
    `);
  }

  override async down(): Promise<void> {
    this.addSql('drop table if exists "cms_footer_pages";');
  }
}
