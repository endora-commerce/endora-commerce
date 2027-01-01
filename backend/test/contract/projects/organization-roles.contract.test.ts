import { expect } from 'vitest';
import type { BackendServerHandle } from '../../helpers/test-server.js';
import { TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';
import { callProjects, THREE_STAGES } from '../../integration/projects/helpers.js';
import { describeDictionaryContract } from './dictionary-contract.js';

/**
 * Organization roles — `specs/223-project-value-and-parties/contracts/admin-api.md`
 * §2, FR-026: the routes, answers and refusals of `/projects/roles`, and no
 * seeded row (FR-027). A Project uses a role by giving it to one of its
 * Organizations; an archived role stays where it is held and is not given
 * again (422 `PROJECT_ORGANIZATION_ROLE_INVALID`).
 */
async function createWithRole(h: BackendServerHandle, id: string) {
  const response = await callProjects(h, 'POST', '', {
    payload: {
      title: 'An Organization in a role',
      stages: THREE_STAGES,
      organizationIds: [TEST_ORGANIZATION_ID],
      roles: [{ organizationId: TEST_ORGANIZATION_ID, roleId: id }],
    },
  });
  const projectId = response.statusCode === 201 ? (response.json() as { data: { id: string } }).data.id : '';
  return { response, projectId };
}

describeDictionaryContract({
  path: '/organization-roles',
  table: 'project_organization_roles',
  objectType: 'project_organization_role',
  actionPrefix: 'projects.organization_role',
  seeded: [],
  use: async (h, id) => {
    const { response, projectId } = await createWithRole(h, id);
    expect(response.statusCode, response.body).toBe(201);
    return projectId;
  },
  shown: (project, id) => project.organizations.find((organization) => organization.role?.id === id)?.role ?? undefined,
  useAnew: createWithRole,
  archivedRefusal: 'PROJECT_ORGANIZATION_ROLE_INVALID',
});
