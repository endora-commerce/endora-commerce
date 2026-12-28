import { Migration } from '@mikro-orm/migrations';

/**
 * An Organization's own record of the values its writes changed (issue #1031;
 * `specs/conventions/audit-state.md` §3). The platform audit log names the
 * changed fields and points at a row by `valueChangeId`; the Organization's
 * history shows the values from here. The rows go with the Organization
 * (`on delete cascade`).
 */
export class Migration20261228T055245OrganizationsValueChanges extends Migration {
  override async up(): Promise<void> {
    this.addSql(`
      create table "organization_value_changes" (
        "id" uuid not null default gen_random_uuid(),
        "organization_id" uuid not null,
        "before" jsonb not null,
        "after" jsonb not null,
        "at" timestamptz not null default now(),
        constraint "organization_value_changes_pkey" primary key ("id"),
        constraint "organization_value_changes_organization_fk" foreign key ("organization_id")
          references "organizations" ("id") on delete cascade
      );
    `);
    this.addSql(
      `create index "organization_value_changes_organization_idx" on "organization_value_changes" ("organization_id");`,
    );
  }

  override async down(): Promise<void> {
    this.addSql(`drop table if exists "organization_value_changes";`);
  }
}
