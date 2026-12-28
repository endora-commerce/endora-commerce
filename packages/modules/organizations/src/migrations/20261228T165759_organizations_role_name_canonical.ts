import { Migration } from '@mikro-orm/migrations';
import { canonicalRoleName, mergeRoleNameKey } from '../backend/services/organization-role-name.js';

interface RoleNameRow {
  id: string;
  name: string;
  name_normalized: string;
}

/**
 * Issue #2733 — organization role names are compared in their canonical form.
 *
 * `organization_roles.name_normalized` held `name.trim().toLowerCase()`; the
 * role Commands now write `canonicalRoleName(name)` (NFKC, invisible format
 * characters removed, whitespace collapsed and trimmed, `toLowerCase()`). This
 * migration brings the existing custom roles to the same form and keeps every
 * one of them:
 *
 * 1. drops the partial unique index, which the backfill would otherwise trip
 *    over on the first two roles that collide in the new form;
 * 2. adds `name_collision_kept boolean not null default false`, and widens
 *    `name_normalized` to `text` — NFKC can make a name longer than the 80
 *    characters `name` allows;
 * 3. rewrites `name_normalized` with `canonicalRoleName`, **in TypeScript**,
 *    `BATCH_SIZE` rows at a time in `id` order — the one function the Commands
 *    use, so the stored form and the compared form cannot disagree, and no SQL
 *    copy of NFKC, of `\p{Cf}` or of a collation-dependent `lower()` exists. Its
 *    answers are pinned by `organization-role-name.test.ts`; a change to it
 *    needs a new backfill, never an edit of this one;
 * 4. flags, in each Organization, every custom role whose canonical form an
 *    older role (by `created_at`, then `id`) already holds — the oldest of a
 *    group stays unflagged. Nothing is renamed or removed. A role whose name a
 *    predefined role uses is not flagged: the Commands check only a new role or
 *    a rename;
 * 5. re-creates the index as `(organization_id, name_normalized) where kind =
 *    'custom' and not name_collision_kept`, so every unflagged role — every role
 *    created or renamed from now on — stays unique in the database too.
 *
 * A data step outside the Command Bus, as a backfill is: it derives a
 * comparison column from a column it does not change, and writes no audit
 * entry. Every table touched is this module's own.
 *
 * Repeatable: the index is dropped and re-created by name, the column is added
 * `if not exists`, the backfill writes only rows whose stored form differs, and
 * the flag step only flags. `down()` restores the previous form —
 * `mergeRoleNameKey`, which is `name.trim().toLowerCase()` as the Commands wrote
 * it — the `varchar(80)` column and the previous index, and drops the flag. It
 * fails, and changes nothing, if two roles of one Organization are equal in that
 * older form, which the newer Commands' stricter check makes unreachable for
 * roles created after the upgrade.
 *
 * Registration is a regeneration: `pnpm --filter backend run composer:generate`.
 */
export class Migration20261228T165759OrganizationsRoleNameCanonical extends Migration {
  /** Custom roles read and rewritten per round trip. */
  static readonly BATCH_SIZE = 500;

  override async up(): Promise<void> {
    await this.execute(`drop index if exists "organization_roles_custom_name_unique";`);
    await this.execute(
      `alter table "organization_roles" add column if not exists "name_collision_kept" boolean not null default false;`,
    );
    await this.execute(`alter table "organization_roles" alter column "name_normalized" type text;`);

    await this.#rewriteComparisonForm(canonicalRoleName);

    await this.execute(`
      update "organization_roles" r
         set "name_collision_kept" = true
       where r."kind" = 'custom'
         and not r."name_collision_kept"
         and exists (
           select 1 from "organization_roles" o
            where o."organization_id" = r."organization_id"
              and o."kind" = 'custom'
              and o."name_normalized" = r."name_normalized"
              and (o."created_at", o."id") < (r."created_at", r."id")
         );
    `);
    await this.execute(
      `create unique index if not exists "organization_roles_custom_name_unique" on "organization_roles" ("organization_id", "name_normalized") ` +
        `where "kind" = 'custom' and not "name_collision_kept";`,
    );
  }

  override async down(): Promise<void> {
    await this.execute(`drop index if exists "organization_roles_custom_name_unique";`);
    await this.#rewriteComparisonForm(mergeRoleNameKey);
    await this.execute(`alter table "organization_roles" alter column "name_normalized" type varchar(80);`);
    await this.execute(`alter table "organization_roles" drop column if exists "name_collision_kept";`);
    await this.execute(
      `create unique index if not exists "organization_roles_custom_name_unique" on "organization_roles" ("organization_id", "name_normalized") ` +
        `where "kind" = 'custom';`,
    );
  }

  /** Sets every custom role's `name_normalized` to `form(name)`, batch by batch in `id` order. */
  async #rewriteComparisonForm(form: (name: string) => string): Promise<void> {
    const batchSize = Migration20261228T165759OrganizationsRoleNameCanonical.BATCH_SIZE;
    let after = '00000000-0000-0000-0000-000000000000';
    for (;;) {
      const rows = (await this.execute(
        `select "id", "name", "name_normalized" from "organization_roles"
          where "kind" = 'custom' and "id" > ?::uuid order by "id" limit ?`,
        [after, batchSize],
      )) as unknown as RoleNameRow[];
      const changed = rows
        .map((row) => ({ id: row.id, form: form(row.name) }))
        .filter((row, index) => row.form !== rows[index]?.name_normalized);
      if (changed.length > 0) {
        await this.execute(
          `update "organization_roles" r
              set "name_normalized" = v."form"
             from json_to_recordset(?::json) as v("id" uuid, "form" text)
            where r."id" = v."id"`,
          [JSON.stringify(changed)],
        );
      }
      const last = rows.at(-1);
      if (last === undefined || rows.length < batchSize) return;
      after = last.id;
    }
  }
}
