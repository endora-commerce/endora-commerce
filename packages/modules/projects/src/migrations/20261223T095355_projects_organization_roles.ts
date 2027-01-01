import { Migration } from '@mikro-orm/migrations';

/**
 * Organization roles (`specs/223-project-value-and-parties/` data-model §2,
 * research R-7, FR-026 – FR-029).
 *
 * - `project_organization_roles`: the list, in the shape of `project_roles`.
 *   **No row is seeded** (FR-027).
 * - `project_organizations.role_id`: the role an Organization holds in a
 *   Project — at most one, as the pair is the key; nullable, so every pair
 *   already there has none. `on delete restrict`: a role a Project holds is
 *   not deleted. The partial index answers "is it in use".
 *
 * Additive: a nullable column with no default rewrites no table, and the
 * version deployed before this one reads and writes `project_organizations`
 * by its two key columns, which are unchanged. The composite foreign key from
 * `project_links` refers to the primary key only and is untouched.
 *
 * `down()` drops the column, then the table: the roles are lost; the
 * Organizations of every Project and its links are kept.
 */
export class Migration20261223T095355ProjectsOrganizationRoles extends Migration {
  override async up(): Promise<void> {
    this.addSql(`
      create table if not exists "project_organization_roles" (
        "id" uuid not null default gen_random_uuid(),
        "code" text not null,
        "name" jsonb not null default '{}',
        "default_name" text not null,
        "is_system" boolean not null default false,
        "archived_at" timestamptz null,
        "position" int not null,
        "created_at" timestamptz not null default now(),
        "updated_at" timestamptz not null default now(),
        constraint "project_organization_roles_pkey" primary key ("id"),
        constraint "project_organization_roles_code_unique" unique ("code"),
        constraint "project_organization_roles_default_name_length_check" check (char_length("default_name") between 1 and 120)
      );
    `);
    this.addSql(`alter table "project_organizations" add column if not exists "role_id" uuid null;`);
    this.addSql(`do $$ begin
      if not exists (select 1 from pg_constraint where conname = 'project_organizations_role_fk') then
        alter table "project_organizations" add constraint "project_organizations_role_fk"
          foreign key ("role_id") references "project_organization_roles" ("id") on delete restrict;
      end if;
    end $$;`);
    this.addSql(
      `create index if not exists "project_organizations_role_id_index" on "project_organizations" ("role_id") ` +
        `where "role_id" is not null;`,
    );
  }

  override async down(): Promise<void> {
    this.addSql(`drop index if exists "project_organizations_role_id_index";`);
    this.addSql(`alter table "project_organizations" drop constraint if exists "project_organizations_role_fk";`);
    this.addSql(`alter table "project_organizations" drop column if exists "role_id";`);
    this.addSql(`drop table if exists "project_organization_roles";`);
  }
}
