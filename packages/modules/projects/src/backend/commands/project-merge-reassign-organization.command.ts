import type { EntityManager } from '@mikro-orm/postgresql';
import type { MergeStepInput } from '@endora-commerce/contracts';
import type { Command } from '@endora-commerce/platform/commands';
import { recordOrganizationRoleChanges } from '../services/organization-role-history.js';

/**
 * `projects.project.merge_reassign_organization` (`specs/192-organization-merge/`
 * T066, `contracts/participant-dispositions.md` §A) — one batch of the
 * `projects` participant of an Organization merge (this module as an
 * Organization holder, not as the Project host), as one Command. Per Project
 * the loser takes part in, in Project order:
 *
 *  1. the survivor becomes one of the Project's Organizations, unless it is
 *     already (union), with the loser's role there; a survivor already on the
 *     Project keeps its own role, or takes the loser's when it has none
 *     (`specs/223-project-value-and-parties/` FR-035). Repeated by every batch
 *     until the loser's row goes, and changing nothing the second time;
 *  2. the Project's records linked under the loser are re-pointed at the
 *     survivor — `project_links` holds a foreign key into
 *     `project_organizations`, so the twin must exist first and the loser's
 *     row can go only once nothing is linked under it;
 *  3. the loser's `project_organizations` row is deleted.
 *
 * Steps 2 and 3 consume loser-side state (R-3), each moved link and each
 * deleted row counting one unit of `batchSize`; a Project whose links outrun
 * the batch keeps its loser row until a later batch has moved the rest.
 *
 * Irreversible, no event (R-13). Audit: `objectType` = `organization`,
 * `objectId` = the survivor, `stateAfter = { mergeId, loserId, moved, ids }`;
 * a role the survivor comes to hold on a Project is also one
 * `projects.project.organization_role_set` child entry on that Project, with
 * the role's name of the time (FR-034).
 */
export async function projectOrganizationMergeCounts(em: EntityManager, loserId: string): Promise<Record<string, number>> {
  const [organizations, links] = await Promise.all([
    em.execute<Array<{ count: number }>>(
      `select count(*)::int as "count" from "project_organizations" where "organization_id" = ?`,
      [loserId],
    ),
    em.execute<Array<{ count: number }>>(`select count(*)::int as "count" from "project_links" where "organization_id" = ?`, [
      loserId,
    ]),
  ]);
  return {
    'ProjectOrganization.organizationId': Number(organizations[0]?.count ?? 0),
    'ProjectLink.organizationId': Number(links[0]?.count ?? 0),
  };
}

export interface ProjectMergeReassignOrganizationResult {
  readonly moved: number;
  readonly ids: readonly string[];
}

export function makeProjectMergeReassignOrganizationCommand(
  input: MergeStepInput,
): Command<ProjectMergeReassignOrganizationResult> {
  return {
    action: 'projects.project.merge_reassign_organization',
    objectType: 'organization',
    objectId: input.survivorId,
    run: async (ctx) => {
      const em = ctx.em as EntityManager;
      let budget = Math.max(1, input.batchSize);
      const ids: string[] = [];
      const projects = await em.execute<Array<{ project_id: string }>>(
        `select "project_id" from "project_organizations" where "organization_id" = ? order by "project_id" limit ? for update`,
        [input.loserId, budget],
      );
      for (const { project_id: projectId } of projects) {
        if (budget <= 0) break;
        const [held] = await em.execute<Array<{ role_id: string | null }>>(
          `select "role_id" from "project_organizations" where "project_id" = ? and "organization_id" = ?`,
          [projectId, input.survivorId],
        );
        const [holds] = await em.execute<Array<{ role_id: string | null }>>(
          `insert into "project_organizations" ("project_id", "organization_id", "role_id")
             select ?, ?, l."role_id" from "project_organizations" l where l."project_id" = ? and l."organization_id" = ?
           on conflict ("project_id", "organization_id")
             do update set "role_id" = coalesce("project_organizations"."role_id", excluded."role_id")
           returning "role_id"`,
          [projectId, input.survivorId, projectId, input.loserId],
        );
        // FR-034: the role the survivor comes to hold here, recorded as an ordinary change is —
        // once, as the batch that repeats the statement finds the role already in place.
        await recordOrganizationRoleChanges(ctx, projectId, [
          { organizationId: input.survivorId, before: held?.role_id ?? null, after: holds?.role_id ?? null },
        ]);
        const links = await em.execute<Array<{ id: string }>>(
          `update "project_links" set "organization_id" = ? where "id" = any(array(` +
            `select "id" from "project_links" where "project_id" = ? and "organization_id" = ? order by "id" limit ? for update)) ` +
            `returning "id"`,
          [input.survivorId, projectId, input.loserId, budget],
        );
        for (const link of links) ids.push(link.id);
        budget -= links.length;
        if (budget <= 0) break;
        const left = await em.execute<Array<{ one: number }>>(
          `select 1 as "one" from "project_links" where "project_id" = ? and "organization_id" = ? limit 1`,
          [projectId, input.loserId],
        );
        if (left.length > 0) break;
        await em.execute(`delete from "project_organizations" where "project_id" = ? and "organization_id" = ?`, [
          projectId,
          input.loserId,
        ]);
        ids.push(projectId);
        budget -= 1;
      }
      const result = { moved: ids.length, ids };
      if (ids.length === 0) return { result, skipAudit: true };
      return {
        result,
        before: null,
        after: { mergeId: input.mergeId, loserId: input.loserId, moved: ids.length, ids },
      };
    },
  };
}
