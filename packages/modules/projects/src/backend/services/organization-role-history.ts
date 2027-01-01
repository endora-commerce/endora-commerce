import type { EntityManager } from '@mikro-orm/postgresql';
import type { CommandContext } from '@endora-commerce/platform/commands';
import { recordChildValueChange } from './project-audit-state.js';

/** An Organization role's names, as the Project's history keeps them (FR-034). */
export type OrganizationRoleNames = { name: Record<string, string>; defaultName: string };

/** One Organization's role on one Project, before and after a write. */
export interface OrganizationRoleChange {
  readonly organizationId: string;
  readonly before: string | null;
  readonly after: string | null;
}

/** The names of `roleIds` as they are now, by id. */
export async function organizationRoleNames(
  em: EntityManager,
  roleIds: readonly (string | null)[],
): Promise<Map<string, OrganizationRoleNames>> {
  const ids = [...new Set(roleIds.filter((id): id is string => id !== null))];
  if (ids.length === 0) return new Map();
  const rows = (await em.execute(
    `select r."id", r."name", r."default_name" from "project_organization_roles" r where r."id" = any(?::uuid[])`,
    [`{${ids.join(',')}}`],
  )) as Array<{ id: string; name: Record<string, string>; default_name: string }>;
  return new Map(rows.map((row) => [row.id, { name: row.name, defaultName: row.default_name }]));
}

/**
 * The audit state of `projects.project.organization_role_set` — the role ids in
 * the entry, the names of the time in the Project's store (FR-034), so a
 * renamed role does not rewrite the history and the reach filter of the
 * history drops the names with the Organization's id.
 */
export function organizationRoleChangeState(
  em: EntityManager,
  projectId: string,
  change: OrganizationRoleChange,
  names: ReadonlyMap<string, OrganizationRoleNames>,
): { before: Record<string, unknown>; after: Record<string, unknown> } {
  const named = (roleId: string | null) => (roleId === null ? null : (names.get(roleId) ?? null));
  return {
    before: { organizationId: change.organizationId, roleId: change.before },
    after: {
      organizationId: change.organizationId,
      roleId: change.after,
      ...recordChildValueChange(em, projectId, {
        before: { organizationRole: named(change.before) },
        after: { organizationRole: named(change.after) },
      }),
    },
  };
}

/**
 * Records, as child Commands of a write that changed roles by SQL of its own —
 * the merge steps (FR-034, FR-035) — each change where the role really moved,
 * one `projects.project.organization_role_set` entry per Organization, as the
 * ordinary role change records it. Recorded in the write's transaction, so a
 * batch that rolls back records nothing and a re-run that finds the role
 * already in place records nothing again.
 */
export async function recordOrganizationRoleChanges(
  ctx: CommandContext,
  projectId: string,
  changes: readonly OrganizationRoleChange[],
): Promise<void> {
  const real = changes.filter((change) => change.before !== change.after);
  if (real.length === 0) return;
  if (!ctx.run) throw new Error('projects.project.organization_role_set is a child Command; run its parent on the Command Bus.');
  const names = await organizationRoleNames(ctx.em, real.flatMap((change) => [change.before, change.after]));
  for (const change of real) {
    await ctx.run<null>({
      action: 'projects.project.organization_role_set',
      objectType: 'project',
      objectId: projectId,
      run: async ({ em }) => ({ result: null, ...organizationRoleChangeState(em as EntityManager, projectId, change, names) }),
    });
  }
}
