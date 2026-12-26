import { Migration } from '@mikro-orm/migrations';

/**
 * `url_redirect_channel_states.failed_since` (`specs/213-url-redirects/data-model.md` §2, T150):
 * since when the channel's compile fails for good. `null` once a compile succeeds.
 */
export class Migration20261226T164650UrlRedirectsCompileFailure extends Migration {
  override async up(): Promise<void> {
    this.addSql('alter table "url_redirect_channel_states" add column "failed_since" timestamptz null;');
  }

  override async down(): Promise<void> {
    this.addSql('alter table "url_redirect_channel_states" drop column "failed_since";');
  }
}
