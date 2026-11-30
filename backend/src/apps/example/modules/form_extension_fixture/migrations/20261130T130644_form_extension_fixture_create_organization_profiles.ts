import { Migration } from '@mikro-orm/migrations';

/**
 * `form_extension_fixture` — its side table on `organizations`
 * (`specs/193-admin-form-extensions/` WP-G, T075; `specs/187-side-table-extensions/`):
 * one row per Organization holding the values of the fixture's slot fields,
 * the ERP customer number and the dispatch policy. Both are nullable: a slot
 * value is never required (D-300.17).
 *
 * The shape 187's physical rules verify after every `migrate` and at boot
 * (`contracts/verification-rules.md` §4): the primary key is exactly one column,
 * `organization_id`, and that column is a foreign key to the host's primary key
 * with `on delete cascade` — an Organization's profile goes with it, and nothing
 * else does.
 *
 * Read from this directory at runtime under `DEPLOYMENT=example` and applied
 * under the foreign-schema guard with no exemption: the foreign key references
 * `organizations`, which the manifest declares, so it is no foreign write.
 */
export class Migration20261130T130644FormExtensionFixtureCreateOrganizationProfiles extends Migration {
  override async up(): Promise<void> {
    this.addSql(`
      create table "form_extension_fixture_organization_profiles" (
        "organization_id" uuid not null,
        "customer_number" text null,
        "dispatch_policy" text null,
        "updated_at" timestamptz not null default now(),
        constraint "form_extension_fixture_organization_profiles_pkey" primary key ("organization_id"),
        constraint "form_extension_fixture_organization_profiles_organization_fk"
          foreign key ("organization_id") references "organizations" ("id") on delete cascade
      );
    `);
  }

  override async down(): Promise<void> {
    this.addSql(`drop table if exists "form_extension_fixture_organization_profiles";`);
  }
}
