import type { EntityManager } from '@mikro-orm/postgresql';
import { ProjectOrganizationRole } from '../entities/project-organization-role.entity.js';
import { DictionaryService, type DictionaryServiceDeps } from './dictionary-service.js';

/**
 * Organization roles (`specs/223-project-value-and-parties/` FR-026 – FR-027,
 * research R-7): what an Organization does in a Project. The list starts empty;
 * every row is the operator's. A role is a label on the pair
 * (`project_organizations.role_id`) — it grants no permission and does not
 * change who sees the Project (FR-031, FR-032).
 *
 * A role is **in use** while an Organization holds it on a Project, a merged
 * one included. The column has a foreign key (`on delete restrict`), so no
 * advisory lock is needed: a write naming the role reads it `for key share`
 * inside its Command (`project-service.ts`), which the delete's row lock
 * waits for, and a delete the schema still refuses answers "in use"
 * (`dictionary-service.ts`).
 */
export async function organizationRoleInUse(em: EntityManager, id: string): Promise<boolean> {
  const [row] = (await em.execute(
    `select exists (select 1 from "project_organizations" where "role_id" = ?) as "used"`,
    [id],
  )) as [{ used: boolean }];
  return row.used;
}

export function createOrganizationRoleService(deps: DictionaryServiceDeps): DictionaryService {
  return new DictionaryService(deps, {
    entity: ProjectOrganizationRole,
    table: 'project_organization_roles',
    objectType: 'project_organization_role',
    actionPrefix: 'projects.organization_role',
    fallbackCode: 'role',
    inUse: organizationRoleInUse,
  });
}
