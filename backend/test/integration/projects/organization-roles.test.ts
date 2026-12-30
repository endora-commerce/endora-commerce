import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  ProjectOrganizationRoleResponseSchema,
  ProjectListResponseSchema,
  RecordHistoryPageSchema,
  type ProjectCommandPort,
  type ProjectDetail,
} from '@endora-commerce/contracts';
import { withSystemScopeActingFor } from '@endora-commerce/platform/tenancy';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { seedCrmAdmin, seedCrmOrganization, seedCrmSalesRep } from '../../helpers/seed-crm.js';
import { tapStatements } from '../../helpers/statement-tap.js';
import { TEST_ADMIN_ID } from '../../helpers/test-actors.js';
import { callProjects, createProject, deleteProjects, errorShape, getProject } from './helpers.js';
// The process's frozen set, at the platform's build output as the server loads it (the precedent
// is `platform/merge-freeze-move-off.test.ts`).
import { mergeFreezeState } from '../../../../packages/platform/dist/tenancy/merge-freeze.js';

/**
 * `specs/223-project-value-and-parties/` FR-028 – FR-030, FR-033, FR-048 — the
 * role an Organization holds in a Project, written with the Project's
 * Organizations (`POST /projects`, `PUT /projects/:id/organizations`, research
 * R-7) and shown with them.
 *
 * A change of roles alone is a write of the Project's set: it is held to
 * `configurationVersion` and moves it, and is refused while the Project or the
 * Organization is being merged. Every refusal leaves the set, the version and
 * the trail as they were.
 */
describe('projects — Organization roles on a Project (223)', () => {
  let h: BackendServerHandle;
  let orgA: string;
  let orgB: string;
  let orgC: string;
  let designer: string;
  let installer: string;
  const projects: string[] = [];
  const roles: string[] = [];

  async function addRole(defaultName: string): Promise<string> {
    const response = await callProjects(h, 'POST', '/organization-roles', {
      payload: { defaultName, name: { en: defaultName, pl: `${defaultName} (pl)` } },
    });
    expect(response.statusCode, response.body).toBe(201);
    const id = ProjectOrganizationRoleResponseSchema.parse(response.json()).data.id;
    roles.push(id);
    return id;
  }

  /** A Project with `organizationIds`, the roles given by `given`. */
  async function projectWith(organizationIds: string[], given: Record<string, string> = {}): Promise<ProjectDetail> {
    const project = await createProject(h, {
      title: `Roles ${randomUUID().slice(0, 8)}`,
      visibility: 'everyone',
      organizationIds,
      roles: Object.entries(given).map(([organizationId, roleId]) => ({ organizationId, roleId })),
    });
    projects.push(project.id);
    return project;
  }

  /** The stored roles of a Project's Organizations, by Organization. */
  async function stored(projectId: string): Promise<Record<string, string | null>> {
    const rows = (await h
      .em()
      .getConnection()
      .execute(`select "organization_id", "role_id" from "project_organizations" where "project_id" = ?`, [projectId])) as Array<{
      organization_id: string;
      role_id: string | null;
    }>;
    return Object.fromEntries(rows.map((row) => [row.organization_id, row.role_id]));
  }

  /** What a refusal must leave as it was: the set with its roles, the version, the trail. */
  async function state(projectId: string) {
    const [project] = (await h
      .em()
      .getConnection()
      .execute(`select "configuration_version" from "projects" where "id" = ?`, [projectId])) as Array<{ configuration_version: number }>;
    const trail = await h.auditLogService.query({ objectType: 'project', objectId: projectId });
    return { roles: await stored(projectId), configurationVersion: project!.configuration_version, entries: trail.length };
  }

  /** Until a statement of this database waits on a lock — the write queued behind the hand-held row. */
  async function waitForLockWaiter(): Promise<void> {
    const deadline = Date.now() + 10_000;
    for (;;) {
      const rows = (await h
        .em()
        .getConnection()
        .execute(
          `select 1 from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock' limit 1`,
        )) as unknown[];
      if (rows.length > 0) return;
      if (Date.now() > deadline) throw new Error('no statement came to wait on the lock');
      await new Promise((resolve) => setImmediate(resolve));
    }
  }

  function setOrganizations(projectId: string, payload: Record<string, unknown>, cookies?: { b2b_session: string }) {
    return callProjects(h, 'PUT', `/${projectId}/organizations`, { payload, ...(cookies ? { cookies } : {}) });
  }

  beforeAll(async () => {
    h = await setupBackendServer();
    orgA = await seedCrmOrganization(h.em(), 'Roles A');
    orgB = await seedCrmOrganization(h.em(), 'Roles B');
    orgC = await seedCrmOrganization(h.em(), 'Roles C');
    const suffix = randomUUID().slice(0, 8);
    designer = await addRole(`Designer ${suffix}`);
    installer = await addRole(`Installer ${suffix}`);
  });

  afterAll(async () => {
    await deleteProjects(h, projects);
    if (roles.length > 0) {
      await h.em().getConnection().execute(`delete from "project_organization_roles" where "id" = any(?::uuid[])`, [`{${roles.join(',')}}`]);
    }
    await teardownBackendServer(h);
  });

  it('a Project is created with the roles given, and shows each Organization with its role or none (FR-028, FR-030)', async () => {
    const project = await projectWith([orgA, orgB], { [orgA]: designer });
    const shown = Object.fromEntries(project.organizations.map((organization) => [organization.id, organization.role]));
    expect(shown).toEqual({
      [orgA]: { id: designer, name: expect.stringMatching(/^Designer /), archived: false },
      [orgB]: null,
    });
    expect(await stored(project.id)).toEqual({ [orgA]: designer, [orgB]: null });
  });

  it('an Organization that stays keeps its role when the request names no role for it — on the route and on the port (FR-033)', async () => {
    const project = await projectWith([orgA, orgB], { [orgA]: designer, [orgB]: installer });
    // An old client: no `roles` at all, an Organization added.
    const added = await setOrganizations(project.id, { organizationIds: [orgA, orgB, orgC] });
    expect(added.statusCode, added.body).toBe(200);
    // `roles` naming one Organization only.
    const partial = await setOrganizations(project.id, {
      organizationIds: [orgA, orgB, orgC],
      roles: [{ organizationId: orgC, roleId: designer }],
    });
    expect(partial.statusCode, partial.body).toBe(200);
    const port = h.container.resolve<ProjectCommandPort>('projectCommandPort');
    await withSystemScopeActingFor(TEST_ADMIN_ID, 'test: organization roles', () =>
      port.setOrganizations(project.id, { organizationIds: [orgA, orgB] }),
    );
    expect(await stored(project.id)).toEqual({ [orgA]: designer, [orgB]: installer });
  });

  it('`null` takes a role away; a change of roles alone moves the configuration version and is one audited child', async () => {
    const project = await projectWith([orgA, orgB], { [orgA]: designer });
    const before = await state(project.id);
    const response = await setOrganizations(project.id, {
      organizationIds: [orgA, orgB],
      roles: [
        { organizationId: orgA, roleId: null },
        { organizationId: orgB, roleId: installer },
      ],
      configurationVersion: before.configurationVersion,
    });
    expect(response.statusCode, response.body).toBe(200);
    expect(await stored(project.id)).toEqual({ [orgA]: null, [orgB]: installer });
    const after = await state(project.id);
    expect(after.configurationVersion).toBe(before.configurationVersion + 1);
    const changes = (await h.auditLogService.query({ objectType: 'project', objectId: project.id }))
      .filter((entry) => entry.action === 'projects.project.organization_role_set')
      .map((entry) => [entry.stateBefore, entry.stateAfter]);
    expect(changes).toEqual(
      expect.arrayContaining([
        [
          { organizationId: orgA, roleId: designer },
          { organizationId: orgA, roleId: null, changedFields: ['organizationRole'], valueChangeId: expect.any(String) },
        ],
        [
          { organizationId: orgB, roleId: null },
          { organizationId: orgB, roleId: installer, changedFields: ['organizationRole'], valueChangeId: expect.any(String) },
        ],
      ]),
    );
    expect(changes).toHaveLength(2);
    // Sending the roles as they are writes nothing.
    const again = await setOrganizations(project.id, {
      organizationIds: [orgA, orgB],
      roles: [{ organizationId: orgB, roleId: installer }],
    });
    expect(again.statusCode, again.body).toBe(200);
    expect(await state(project.id)).toEqual(after);
  });

  /**
   * The schema takes an id in either case and compares Organizations without
   * it; the stored set, the roles and the role's name in the history must not
   * depend on the case a client wrote an id in.
   */
  it.each([
    {
      label: 'create: a role for an Organization written in capitals',
      given: () => ({ ids: [orgA, orgB], roles: { [orgA.toUpperCase()]: designer } }),
      put: null,
      expected: () => ({ [orgA]: designer, [orgB]: null }),
      named: () => orgA,
    },
    {
      label: 'set: the Organizations written in capitals, no roles',
      given: () => ({ ids: [orgA, orgB], roles: { [orgA]: designer } }),
      put: () => ({ organizationIds: [orgA.toUpperCase(), orgB.toUpperCase()] }),
      expected: () => ({ [orgA]: designer, [orgB]: null }),
      named: null,
    },
    {
      label: 'set: `null` for an Organization written in capitals',
      given: () => ({ ids: [orgA, orgB], roles: { [orgA]: designer } }),
      put: () => ({ organizationIds: [orgA, orgB], roles: [{ organizationId: orgA.toUpperCase(), roleId: null }] }),
      expected: () => ({ [orgA]: null, [orgB]: null }),
      named: null,
    },
    {
      label: 'set: a role written in capitals',
      given: () => ({ ids: [orgA, orgB], roles: {} }),
      put: () => ({ organizationIds: [orgA, orgB], roles: [{ organizationId: orgB, roleId: installer.toUpperCase() }] }),
      expected: () => ({ [orgA]: null, [orgB]: installer }),
      named: () => orgB,
    },
  ])('ids in capitals mean the same Organizations and roles — $label', async ({ given, put, expected, named }) => {
    const start = given();
    const project = await projectWith(start.ids, start.roles);
    if (put) {
      const response = await setOrganizations(project.id, put());
      expect(response.statusCode, response.body).toBe(200);
    }
    expect(await stored(project.id)).toEqual(expected());
    if (!named) return;
    const history = await callProjects(h, 'GET', `/${project.id}/history?limit=50`);
    expect(history.statusCode, history.body).toBe(200);
    const entries = RecordHistoryPageSchema.parse(history.json()).data;
    const organizationId = named();
    const roleName = expect.objectContaining({ defaultName: expect.any(String) });
    const create = entries.find((entry) => entry.action === 'projects.project.create');
    const change = entries.find((entry) => entry.action === 'projects.project.organization_role_set');
    if (put) expect(change?.after).toMatchObject({ organizationId, organizationRole: roleName });
    else expect((create?.after as { organizationRoles?: unknown }).organizationRoles).toEqual({ [organizationId]: roleName });
  });

  it('an archived role stays where it is held and is given nowhere else; an unknown one is refused — 422, nothing written', async () => {
    const archivedRole = await addRole(`Archived ${randomUUID().slice(0, 8)}`);
    const project = await projectWith([orgA, orgB], { [orgA]: archivedRole });
    const archived = await callProjects(h, 'POST', `/organization-roles/${archivedRole}/archive`);
    expect(archived.statusCode, archived.body).toBe(200);
    expect((await getProject(h, project.id)).organizations.find((o) => o.id === orgA)?.role).toMatchObject({
      id: archivedRole,
      archived: true,
    });

    const kept = await setOrganizations(project.id, {
      organizationIds: [orgA, orgB],
      roles: [{ organizationId: orgA, roleId: archivedRole }],
    });
    expect(kept.statusCode, kept.body).toBe(200);

    const before = await state(project.id);
    for (const roleId of [archivedRole, randomUUID()]) {
      const refused = await setOrganizations(project.id, {
        organizationIds: [orgA, orgB],
        roles: [{ organizationId: orgB, roleId }],
      });
      expect(refused.statusCode, refused.body).toBe(422);
      expect(errorShape(refused.body)).toMatchObject({ code: 'PROJECT_ORGANIZATION_ROLE_INVALID' });
    }
    // Also on create, and with an Organization added beside it.
    const created = await callProjects(h, 'POST', '', {
      payload: { title: 'Archived role', organizationIds: [orgA], roles: [{ organizationId: orgA, roleId: archivedRole }], stages: [{ name: 'One', color: '#3b82f6' }] },
    });
    expect(created.statusCode, created.body).toBe(422);
    expect(errorShape(created.body)).toMatchObject({ code: 'PROJECT_ORGANIZATION_ROLE_INVALID' });
    const withAdd = await setOrganizations(project.id, {
      organizationIds: [orgA, orgB, orgC],
      roles: [{ organizationId: orgC, roleId: archivedRole }],
    });
    expect(withAdd.statusCode, withAdd.body).toBe(422);
    expect(await state(project.id)).toEqual(before);
  });

  it('a change of roles alone is held to the version under the lock: a set committed while it waited — 409 PROJECT_CHANGED, nothing written', async () => {
    const project = await projectWith([orgA], { [orgA]: designer });
    const before = await state(project.id);
    // Another write of the set, played by hand: it holds the Project and moves its version.
    const other = h.em().fork();
    await other.begin();
    let committed = false;
    try {
      await other.execute(`select 1 from "projects" where "id" = ? for update`, [project.id]);
      const writing = setOrganizations(project.id, {
        organizationIds: [orgA],
        roles: [{ organizationId: orgA, roleId: installer }],
        configurationVersion: before.configurationVersion,
      });
      await waitForLockWaiter();
      await other.execute(`update "projects" set "configuration_version" = "configuration_version" + 1 where "id" = ?`, [project.id]);
      await other.commit();
      committed = true;
      const response = await writing;
      expect(response.statusCode, response.body).toBe(409);
      expect(errorShape(response.body)).toMatchObject({ code: 'PROJECT_CHANGED' });
    } finally {
      if (!committed) await other.rollback();
    }
    expect(await state(project.id)).toEqual({ ...before, configurationVersion: before.configurationVersion + 1 });
  });

  it.each([
    ['the Project', 'project'],
    ['the Organization', 'organization'],
  ] as const)('a change of roles alone while %s is being merged — 409 RECORD_MERGE_IN_PROGRESS, nothing written', async (_label, hostType) => {
    const project = await projectWith([orgA], { [orgA]: designer });
    const before = await state(project.id);
    mergeFreezeState.freeze(hostType, hostType === 'project' ? project.id : orgA, randomUUID());
    try {
      const response = await setOrganizations(project.id, {
        organizationIds: [orgA],
        roles: [{ organizationId: orgA, roleId: installer }],
      });
      expect(response.statusCode, response.body).toBe(409);
      expect(errorShape(response.body)).toMatchObject({ code: 'RECORD_MERGE_IN_PROGRESS' });
    } finally {
      mergeFreezeState.clear();
    }
    expect(await state(project.id)).toEqual(before);
  });

  it('a caller without projects:write is refused 403 and nothing is written (FR-048)', async () => {
    const project = await projectWith([orgA], { [orgA]: designer });
    const reader = await seedCrmAdmin(h.em(), 'org-role-reader', ['projects:read']);
    try {
      const before = await state(project.id);
      const response = await setOrganizations(
        project.id,
        { organizationIds: [orgA], roles: [{ organizationId: orgA, roleId: installer }] },
        reader.cookies,
      );
      expect(response.statusCode, response.body).toBe(403);
      expect(await state(project.id)).toEqual(before);
    } finally {
      reader.undo();
    }
  });

  it('an Organization out of the caller’s reach answers the one refusal it always has, whether it or its role exists', async () => {
    const project = await projectWith([orgA]);
    const rep = await seedCrmSalesRep(h.em(), [orgA], ['projects:read', 'projects:write']);
    try {
      const before = await state(project.id);
      for (const outsider of [orgB, randomUUID()]) {
        for (const roleId of [designer, randomUUID()]) {
          const response = await setOrganizations(
            project.id,
            { organizationIds: [orgA, outsider], roles: [{ organizationId: outsider, roleId }] },
            rep.cookies,
          );
          expect(response.statusCode, response.body).toBe(422);
          expect(errorShape(response.body)).toMatchObject({ code: 'PROJECT_ORGANIZATION_OUT_OF_SCOPE' });
        }
      }
      expect(await state(project.id)).toEqual(before);
      // Positive control: a role of an Organization in reach is given.
      const given = await setOrganizations(project.id, { organizationIds: [orgA], roles: [{ organizationId: orgA, roleId: designer }] }, rep.cookies);
      expect(given.statusCode, given.body).toBe(200);
      expect(await stored(project.id)).toEqual({ [orgA]: designer });
    } finally {
      rep.undo();
    }
  });

  it('refuses a role for an Organization the body does not name — 400, nothing written', async () => {
    const project = await projectWith([orgA]);
    const before = await state(project.id);
    const response = await setOrganizations(project.id, { organizationIds: [orgA], roles: [{ organizationId: orgB, roleId: designer }] });
    expect(response.statusCode, response.body).toBe(400);
    expect(await state(project.id)).toEqual(before);
  });

  it('the list reads the roles of a whole page in one statement (FR-030)', async () => {
    const page = await Promise.all([1, 2, 3].map(() => projectWith([orgA, orgB], { [orgA]: designer, [orgB]: installer })));
    const ids = new Set(page.map((project) => project.id));
    const statements: string[] = [];
    const untap = tapStatements(h.em(), (statement) => statements.push(statement.sql));
    let listed;
    try {
      const response = await callProjects(h, 'GET', `?organizationId=${orgB}&limit=100`);
      expect(response.statusCode, response.body).toBe(200);
      listed = ProjectListResponseSchema.parse(response.json()).items.filter((item) => ids.has(item.id));
    } finally {
      untap();
    }
    expect(listed).toHaveLength(3);
    for (const item of listed) {
      expect(Object.fromEntries(item.organizations.map((o) => [o.id, o.role?.id ?? null]))).toEqual({ [orgA]: designer, [orgB]: installer });
    }
    expect(statements.filter((sql) => sql.includes('project_organization_roles'))).toHaveLength(1);
  });
});
