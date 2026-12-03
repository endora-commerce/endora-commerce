import { Migration } from '@mikro-orm/migrations';

/**
 * Newsletter consents (`specs/196-newsletter-consents/`, data-model §1–§3).
 *
 * Three tables, all this module's own:
 *
 * - `newsletter_consent_definitions` — the operator-managed consents, one
 *   `InlineRichText` document per language in `texts`;
 * - `sales_channel_newsletter_consent_definitions` — their channel bridge,
 *   read and written only through the platform's membership accessor
 *   (Principle XII); no row means every channel;
 * - `newsletter_subscriber_consents` — one row per consent a subscriber gave,
 *   a snapshot of the text shown. Erased with its subscriber (cascade); a
 *   definition a record names cannot be deleted (restrict).
 *
 * The same migration seeds the default definition `newsletter_marketing`
 * (FR-006, research R-4): a migration runs once on every database, on a fresh
 * install and on an upgrade alike, and `on conflict ("code") do nothing` never
 * overwrites a definition an operator already has. `reviewed_at` stays `null`
 * until an operator saves it, which the admin shows as *not yet reviewed*. The
 * wording is the one the registration consent block carried, frozen here as
 * history.
 *
 * `sales_channels` is the kernel's table, so the bridge's foreign key needs no
 * manifest dependency.
 */
export class Migration20261202T143450NewsletterConsents extends Migration {
  override async up(): Promise<void> {
    this.addSql(`
      create table "newsletter_consent_definitions" (
        "id" uuid not null,
        "code" varchar(64) not null,
        "type" varchar(16) not null,
        "texts" jsonb not null,
        "required" boolean not null default false,
        "active" boolean not null default true,
        "position" integer not null,
        "reviewed_at" timestamptz null,
        "first_granted_at" timestamptz null,
        "version" integer not null default 1,
        "created_at" timestamptz not null,
        "updated_at" timestamptz not null,
        constraint "newsletter_consent_definitions_pkey" primary key ("id"),
        constraint "newsletter_consent_definitions_code_unique" unique ("code"),
        constraint "newsletter_consent_definitions_type_check"
          check ("type" in ('marketing', 'privacy', 'terms')),
        constraint "newsletter_consent_definitions_position_check" check ("position" >= 0)
      );
    `);
    this.addSql(
      'create index "newsletter_consent_definitions_active_position_index" ' +
        'on "newsletter_consent_definitions" ("active", "position");',
    );

    this.addSql(`
      create table "sales_channel_newsletter_consent_definitions" (
        "sales_channel_id" uuid not null,
        "newsletter_consent_definition_id" uuid not null,
        constraint "sales_channel_newsletter_consent_definitions_pkey"
          primary key ("sales_channel_id", "newsletter_consent_definition_id"),
        constraint "sales_channel_newsletter_consent_definitions_channel_fk"
          foreign key ("sales_channel_id") references "sales_channels" ("id") on delete cascade,
        constraint "sales_channel_newsletter_consent_definitions_definition_fk"
          foreign key ("newsletter_consent_definition_id")
          references "newsletter_consent_definitions" ("id") on delete cascade
      );
    `);
    this.addSql(
      'create index "sales_channel_newsletter_consent_definitions_definition_index" ' +
        'on "sales_channel_newsletter_consent_definitions" ("newsletter_consent_definition_id");',
    );

    this.addSql(`
      create table "newsletter_subscriber_consents" (
        "id" uuid not null,
        "subscriber_id" uuid not null,
        "code" varchar(64) not null,
        "type" varchar(16) not null,
        "text" jsonb not null,
        "language" varchar(16) not null,
        "granted_at" timestamptz not null,
        "source" varchar(16) not null,
        "withdrawn_at" timestamptz null,
        "created_at" timestamptz not null,
        constraint "newsletter_subscriber_consents_pkey" primary key ("id"),
        constraint "newsletter_subscriber_consents_subscriber_fk"
          foreign key ("subscriber_id") references "newsletter_subscribers" ("id") on delete cascade,
        constraint "newsletter_subscriber_consents_code_fk"
          foreign key ("code") references "newsletter_consent_definitions" ("code") on delete restrict,
        constraint "newsletter_subscriber_consents_type_check"
          check ("type" in ('marketing', 'privacy', 'terms')),
        constraint "newsletter_subscriber_consents_source_check"
          check ("source" in ('cms-block', 'storefront', 'registration', 'account', 'admin', 'api'))
      );
    `);
    this.addSql(
      'create index "newsletter_subscriber_consents_subscriber_granted_index" ' +
        'on "newsletter_subscriber_consents" ("subscriber_id", "granted_at" desc);',
    );
    this.addSql(
      'create index "newsletter_subscriber_consents_active_code_index" ' +
        'on "newsletter_subscriber_consents" ("code", "subscriber_id") where "withdrawn_at" is null;',
    );

    const texts = {
      'en-US': consentText(
        'Yes, I would like to receive the newsletter and marketing emails. I have read the ',
        'Privacy Policy',
        '.',
      ),
      'pl-PL': consentText(
        'Tak, chcę otrzymywać newsletter i wiadomości marketingowe. Zapoznałem(-am) się z ',
        'Polityką prywatności',
        '.',
      ),
    };
    this.addSql(
      `insert into "newsletter_consent_definitions" ` +
        `("id", "code", "type", "texts", "required", "active", "position", "reviewed_at", "first_granted_at", "version", "created_at", "updated_at") ` +
        `values (gen_random_uuid(), 'newsletter_marketing', 'marketing', '${JSON.stringify(texts).replace(/'/g, "''")}'::jsonb, ` +
        `true, true, 0, null, null, 1, now(), now()) ` +
        `on conflict ("code") do nothing;`,
    );
  }

  override async down(): Promise<void> {
    this.addSql('drop table if exists "newsletter_subscriber_consents";');
    this.addSql('drop table if exists "sales_channel_newsletter_consent_definitions";');
    this.addSql('drop table if exists "newsletter_consent_definitions";');
  }
}

/** One paragraph: the sentence, a link to the privacy policy page, and its close. */
function consentText(before: string, linkText: string, after: string): Record<string, unknown> {
  return {
    type: 'doc',
    content: [
      {
        type: 'paragraph',
        content: [
          { type: 'text', text: before },
          { type: 'text', text: linkText, marks: [{ type: 'link', attrs: { href: '/privacy-policy', target: null } }] },
          { type: 'text', text: after },
        ],
      },
    ],
  };
}
