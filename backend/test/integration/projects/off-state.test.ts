import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { ProjectDetail, ProjectReadPort } from '@endora-commerce/contracts';
import { enterSystemScope, ModuleDisabledError } from '@endora-commerce/platform/kernel';
import { servedActions } from '../../contract/projects/palette-actions-shared.js';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { expectModuleAbsent, withModuleOff, type OffStateAxis } from '../../helpers/off-state.js';
import { AdminNotification } from '../../helpers/package-entities.js';
import { SEED_PRODUCT_101_ID } from '../../helpers/seed-catalog.js';
import { TEST_ADMIN_ID, TEST_CUSTOMER_ID, TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';
import {
  acceptedQuoteRequest,
  checkOutBasket,
  convertQuoteRequestToCart,
  whenOrderCreatedSettled,
} from '../../helpers/quote-conversion.js';
import { topUpStock } from '../../helpers/seed-commerce.js';
import { runWithoutTenantContext } from '../../../src/tenancy/tenant-context.js';
import { callProjects, createProject, deleteProjects, patchStage, stageNamed } from './helpers.js';

/**
 * `projects` off-state — Constitution XVII item 6
 * (`specs/163-projects-and-tasks/contracts/admin-surfaces.md`).
 *
 * Every route of the module is registered through `ctx.routes`, so the gate is
 * applied at the registration seam; this file measures it on both axes —
 * deactivated while platform-available, and platform-unavailable — with full
 * restoration after each. Each story that adds a route adds it below.
 *
 * **Storefront absence** is answered here rather than probed: the module has no
 * storefront route and contributes no storefront element (FR-043).
 *
 * The configuration half is driven over `projects.visibility`, an ordinary
 * module setting, because the activation control itself is the one setting
 * that must stay writable while the module is off.
 */
describe('projects off-state (Constitution XVII)', () => {
  let h: BackendServerHandle;
  const admin = { b2b_session: 'stub-admin-session' };
  const API = '/api/v1/admin/projects';
  const ID = '00000000-0000-4000-8000-0000000071a6';

  beforeAll(async () => {
    h = await setupBackendServer();
  });

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  it('positive control: the Projects list answers while the module is on', async () => {
    const response = await h.app.inject({ method: 'GET', url: API, cookies: admin });
    expect(response.statusCode, response.body).toBe(200);
  });

  it('positive control: the visibility setting is writable while the module is on', async () => {
    const response = await h.app.inject({
      method: 'PUT',
      url: '/api/v1/admin/settings/projects.visibility/value',
      cookies: admin,
      payload: { scope: 'all', value: 'members' },
    });
    expect(response.statusCode, response.body).toBeLessThan(400);
  });

  it('is absent from every surface while off, and restored after', async () => {
    // User Story 1's routes. Each write probe names a Project that does not
    // exist, or sends a body its schema refuses, so the "on" phases write
    // nothing: what is measured is only whether the route claims the module
    // is absent.
    const STAGE = '00000000-0000-4000-8000-0000000071a7';
    const write = (method: 'POST' | 'PATCH' | 'PUT' | 'DELETE', url: string, payload: unknown = {}) => ({
      method,
      url,
      cookies: admin,
      payload,
    });
    await expectModuleAbsent(h, 'projects', {
      routes: [
        { url: API, cookies: admin },
        { url: `${API}/${ID}`, cookies: admin },
        { url: `${API}/${ID}/stage-history`, cookies: admin },
        // Issue #1734 — the Projects list's saved views; the write probes send a
        // body the schema refuses or name a view that does not exist.
        { url: `${API}/list-views`, cookies: admin },
        write('POST', `${API}/list-views`, { name: '' }),
        write('PATCH', `${API}/list-views/${ID}`, { shared: true }),
        write('DELETE', `${API}/list-views/${ID}`, undefined),
        { url: `${API}/roles`, cookies: admin },
        { url: `${API}/loss-reasons`, cookies: admin },
        write('POST', API),
        write('PATCH', `${API}/${ID}`, { title: 'x', version: 1 }),
        write('DELETE', `${API}/${ID}`, undefined),
        write('PUT', `${API}/${ID}/organizations`, { organizationIds: [] }),
        write('PUT', `${API}/${ID}/members`, { members: [] }),
        write('POST', `${API}/${ID}/stages`, { name: 'x', color: '#000000' }),
        write('PATCH', `${API}/${ID}/stages/${STAGE}`, { name: 'x' }),
        write('DELETE', `${API}/${ID}/stages/${STAGE}`, undefined),
        write('PUT', `${API}/${ID}/stages/order`, { stageIds: [STAGE] }),
        write('PUT', `${API}/${ID}/moves`, { moves: [] }),
        write('POST', `${API}/${ID}/move`, { toStageId: STAGE, version: 1 }),
        write('POST', `${API}/${ID}/close`, { outcome: 'completed', version: 1 }),
        write('POST', `${API}/${ID}/reopen`, { version: 1 }),
        // User Story 2's routes.
        { url: `${API}/${ID}/tasks`, cookies: admin },
        write('PUT', `${API}/${ID}/stages/${STAGE}/tasks`, { tasks: [] }),
        write('POST', `${API}/${ID}/stages/${STAGE}/materialize-tasks`),
        // User Story 3's routes — Templates; the write probes name a Template
        // that does not exist or send a body the schema refuses.
        { url: `${API}/templates`, cookies: admin },
        { url: `${API}/templates/${ID}`, cookies: admin },
        write('POST', `${API}/templates`, { name: '' }),
        write('PUT', `${API}/templates/${ID}`, { name: '' }),
        write('POST', `${API}/templates/${ID}/duplicate`),
        write('POST', `${API}/templates/${ID}/archive`),
        write('POST', `${API}/templates/${ID}/restore`),
        // User Story 4's writes — Project Roles and loss reasons. Each names an
        // entry that does not exist, or sends a body the schema refuses.
        ...(['roles', 'loss-reasons'] as const).flatMap((dictionary) => [
          write('POST', `${API}/${dictionary}`, { defaultName: '' }),
          write('PATCH', `${API}/${dictionary}/${ID}`, { defaultName: 'x' }),
          write('POST', `${API}/${dictionary}/${ID}/archive`),
          write('POST', `${API}/${dictionary}/${ID}/restore`),
          write('DELETE', `${API}/${dictionary}/${ID}`, undefined),
        ]),
        // User Story 5's routes — the pickers' lookups and the visibility setting.
        { url: `${API}/lookups/organizations`, cookies: admin },
        { url: `${API}/lookups/admin-users`, cookies: admin },
        { url: `${API}/visibility-setting`, cookies: admin },
        // User Story 6's routes — linked records and the record panel. The
        // write probes name a Project that does not exist.
        { url: `${API}/${ID}/links`, cookies: admin },
        write('POST', `${API}/${ID}/links`, { kind: 'order', recordId: STAGE }),
        write('DELETE', `${API}/${ID}/links/${STAGE}`, undefined),
        { url: `${API}/records/order/${ID}/project`, cookies: admin },
        { url: `${API}/records/task/${ID}/project`, cookies: admin },
        // User Story 7's routes — notes, messages, attachments, history and the
        // reference lookups. The write probes name a Project that does not
        // exist, or send a body the schema refuses (the upload: no multipart).
        { url: `${API}/${ID}/comments?kind=note`, cookies: admin },
        write('POST', `${API}/${ID}/comments`, { kind: 'note', body: 'x' }),
        write('PATCH', `${API}/${ID}/comments/${STAGE}`, { body: 'x' }),
        write('DELETE', `${API}/${ID}/comments/${STAGE}`, undefined),
        write('POST', `${API}/${ID}/messages/read`, { throughMessageId: STAGE }),
        { url: `${API}/${ID}/attachments`, cookies: admin },
        write('POST', `${API}/${ID}/attachments`, { assetId: STAGE }),
        write('POST', `${API}/${ID}/attachments/upload`),
        write('DELETE', `${API}/${ID}/attachments/${STAGE}`, undefined),
        { url: `${API}/${ID}/history`, cookies: admin },
        { url: `${API}/lookups/mentionable`, cookies: admin },
        { url: `${API}/lookups/documents`, cookies: admin },
        // User Story 9's route — the custom fields the list filters on.
        { url: `${API}/custom-field-filters`, cookies: admin },
        // `specs/192-organization-merge/` US6 scenario 4 (FR-072) — Project merge
        // does not exist while the module is off. The write probes name a
        // Project or a merge that does not exist, so the "on" phases write nothing.
        write('POST', `${API}/${ID}/merge-preview`, { loserId: STAGE }),
        write('POST', `${API}/${ID}/merges`, { loserId: STAGE }),
        { url: '/api/v1/admin/project-merges', cookies: admin },
        { url: `/api/v1/admin/project-merges/${ID}`, cookies: admin },
        write('POST', `/api/v1/admin/project-merges/${ID}/resume`, { expectedVersion: 1 }),
        write('POST', `/api/v1/admin/project-merges/${ID}/cancel`, { expectedVersion: 1 }),
        // User Story 10's routes — the seven analytics figures.
        ...['summary', 'durations', 'time-in-stage', 'losses', 'value', 'top-open', 'managers'].map((figure) => ({
          url: `${API}/analytics/${figure}?from=2026-01-01&to=2026-01-31`,
          cookies: admin,
        })),
      ],
      adminPresence: { cookies: admin },
      settingWrite: { code: 'projects.visibility', value: 'everyone', cookies: admin },
    });
  });

  /**
   * User Story 11 — what the module contributes to the platform beyond its
   * routes: six palette actions, the `projects.project` global-search type and
   * `projectReadPort`. Each is measured present, absent on both axes, and back.
   *
   * The rest of the final sweep (T135) is proved where its subject lives, each
   * with its own positive control: the four record panels and the Organization
   * panel withdraw in the admin (`admin/test/modules/projects/ProjectPanel.test.tsx`,
   * `OrganizationProjects.test.tsx`) and their read answers 503 above
   * (`/records/:kind/:id/project`); the *Project* custom-field type in
   * `custom-fields.test.ts`; the `project` Task context — a Project's Tasks
   * leave the Tasks module — in `task-context.test.ts` and `global-search.test.ts`;
   * the asset-deletion scanner, booted while off, in `attachments.test.ts`; and
   * the alert sweep below.
   */
  describe('palette, global search and projectReadPort (User Story 11)', () => {
    // Six since issue #516 added the role and loss-reason dictionaries.
    const ACTIONS = [
      // `specs/192-organization-merge/` US6 (FR-072) — the merge's two.
      'merge-projects',
      'new-project',
      'open-project-analytics',
      'open-project-loss-reasons',
      'open-project-merges',
      // `specs/223-project-value-and-parties/` FR-047, FR-049.
      'open-project-organization-roles',
      'open-project-roles',
      'open-project-templates',
      'open-projects',
    ];
    const capability = async (): Promise<string[]> => {
      const response = await h.app.inject({
        method: 'GET',
        url: '/api/v1/admin/global-search/capability?language=en',
        cookies: admin,
      });
      expect(response.statusCode, response.body).toBe(200);
      return (response.json() as { data: { entityTypes: Array<{ entityType: string }> } }).data.entityTypes.map(
        (entry) => entry.entityType,
      );
    };
    const readPortAnswers = async (): Promise<boolean> => {
      try {
        await enterSystemScope('test: projects read port off-state', async () =>
          h.container.resolve<ProjectReadPort>('projectReadPort').findById(ID),
        );
        return true;
      } catch (error) {
        if (error instanceof ModuleDisabledError) return false;
        throw error;
      }
    };

    it.each<OffStateAxis>(['deactivated', 'platform-unavailable'])(
      'are offered while on, withdrawn while %s, and back after',
      async (axis) => {
        expect(Object.keys(await servedActions(h, 'projects'))).toEqual(ACTIONS);
        expect(await capability()).toContain('projects.project');
        expect(await readPortAnswers()).toBe(true);

        await withModuleOff('projects', axis, async () => {
          expect(await servedActions(h, 'projects')).toEqual({});
          expect(await capability()).not.toContain('projects.project');
          expect(await readPortAnswers()).toBe(false);
        });

        expect(Object.keys(await servedActions(h, 'projects'))).toEqual(ACTIONS);
        expect(await capability()).toContain('projects.project');
        expect(await readPortAnswers()).toBe(true);
      },
    );
  });

  describe('the deadline-alert sweep’s tick (User Story 8)', () => {
    // The consumer of `projects-stage-alerts` is attached through `ctx.worker`,
    // which is what stops it with the module — and which this harness cannot
    // show: it composes with no queue connection, so no consumer is built
    // (`check:subscribe-seam` holds the `Worker` to that seam statically, and
    // `stage-alert-worker.test.ts` the function that builds it).
    //
    // What is driven here is the work's own gate: the function the consumer
    // runs on every tick, exactly as the module composed it, which decides the
    // module's presence before it reads a row. The pass reads its own clock, so
    // the clock is set to 08:30 in Warsaw on the alert's due day.
    const created: string[] = [];
    const tick = () =>
      enterSystemScope('test: projects stage alert tick', () =>
        (h.container.resolve('projectsStageAlertTick') as () => Promise<void>)(),
      );
    const alertsAbout = (projectId: string) =>
      h.em().count(AdminNotification, { subjectId: projectId, kind: 'projects.project.stage_deadline' }, { filters: false });
    const deliveriesOf = async (stageId: string) =>
      (
        (await h
          .em()
          .getConnection()
          .execute(`select 1 from "project_stage_alert_deliveries" where "stage_id" = ?`, [stageId])) as unknown[]
      ).length;
    /** A Project whose Stage alert is due on `dueOn`, the harness administrator its Member. */
    const dueOn = async (dueOn: string) => {
      const project = await createProject(h, {
        title: `off-state alert ${dueOn}`,
        members: [{ adminUserId: TEST_ADMIN_ID, roleIds: [] }],
      });
      created.push(project.id);
      const design = stageNamed(project, 'Design');
      const [year, month, day] = dueOn.split('-').map(Number) as [number, number, number];
      await patchStage(h, project.id, design, {
        alertOffsetsDays: [1],
        deadlineOn: new Date(Date.UTC(year, month - 1, day + 1)).toISOString().slice(0, 10),
      });
      return { projectId: project.id, design };
    };
    const at = (date: string) => {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date(`${date}T07:30:00.000Z`));
    };

    afterEach(() => {
      vi.useRealTimers();
    });

    afterAll(async () => {
      await deleteProjects(h, created);
    });

    it('delivers a due alert while on — the positive control', async () => {
      const { projectId, design } = await dueOn('2033-01-10');
      at('2033-01-10');
      await tick();
      expect(await alertsAbout(projectId)).toBe(1);
      expect(await deliveriesOf(design)).toBe(1);
    });

    it.each<[OffStateAxis, string]>([
      ['deactivated', '2033-01-12'],
      ['platform-unavailable', '2033-01-14'],
    ])('claims nothing and tells nobody while %s, and delivers once after the module is back', async (axis, day) => {
      const { projectId, design } = await dueOn(day);
      at(day);
      await withModuleOff('projects', axis, async () => {
        await tick();
        await tick();
        expect(await alertsAbout(projectId)).toBe(0);
        // Nothing claimed: the alert is still due when the module comes back.
        expect(await deliveriesOf(design)).toBe(0);
      });

      await tick();
      await tick();
      expect(await alertsAbout(projectId)).toBe(1);
      expect(await deliveriesOf(design)).toBe(1);
    });
  });

  /**
   * `specs/207-new-quote-entry-points/` FR-016 — while `projects` is off its
   * subscriber on `rfq.created_by_admin.v1` runs nothing: a create naming a
   * Project as its origin is created as any other, and nothing is linked —
   * not while off, and not once the module is back (the event is not replayed).
   *
   * `specs/219-quote-base-document/` T048 (FR-004, FR-046) — the same for a quote
   * based on another that sits in a Project: it is created and joins no Project.
   * Its control is a second quote based on the same one once the module is back,
   * which does join it.
   */
  describe('a quote request naming a Project as its origin (207 FR-016), or based on a quote in one (219)', () => {
    const created: string[] = [];

    afterAll(async () => {
      await deleteProjects(h, created);
    });

    const linkedQuoteRequests = async (quoteRequestId: string): Promise<number> =>
      (
        (await h
          .em()
          .getConnection()
          .execute(
            `select count(*)::int as "n" from "project_links" where "record_kind" = 'quote_request' and "record_id" = ?`,
            [quoteRequestId],
          )) as Array<{ n: number }>
      )[0]!.n;
    const createQuote = async (extra: Record<string, unknown>): Promise<string> => {
      const response = await h.app.inject({
        method: 'POST',
        url: '/api/v1/admin/quote-requests',
        cookies: admin,
        payload: {
          organizationId: TEST_ORGANIZATION_ID,
          customerAccountId: TEST_CUSTOMER_ID,
          items: [{ productId: SEED_PRODUCT_101_ID, quantity: 1, agreedUnitPrice: 10 }],
          ...extra,
        },
      });
      expect(response.statusCode, response.body).toBe(201);
      return (response.json() as { data: { id: string } }).data.id;
    };

    it.each<OffStateAxis>(['deactivated', 'platform-unavailable'])(
      'is created and linked nowhere while %s, and stays unlinked after',
      async (axis) => {
        const project = await createProject(h, { title: `Origin while off ${axis}`, organizationIds: [TEST_ORGANIZATION_ID] });
        created.push(project.id);
        const quoteRequestId = await withModuleOff('projects', axis, async () => {
          const id = await createQuote({ origin: { type: 'projects_project', id: project.id } });
          expect(await linkedQuoteRequests(id)).toBe(0);
          return id;
        });
        expect(await linkedQuoteRequests(quoteRequestId)).toBe(0);
        const links = await h.app.inject({ method: 'GET', url: `${API}/${project.id}/links`, cookies: admin });
        expect(links.statusCode, links.body).toBe(200);
        expect((links.json() as { data: unknown[] }).data).toEqual([]);
      },
    );

    it.each<OffStateAxis>(['deactivated', 'platform-unavailable'])(
      'a quote based on one in a Project is created and joins none while %s, nor after; one created after does',
      async (axis) => {
        const project = await createProject(h, { title: `Base while off ${axis}`, organizationIds: [TEST_ORGANIZATION_ID] });
        created.push(project.id);
        const base = await createQuote({ origin: { type: 'projects_project', id: project.id } });
        await vi.waitFor(async () => expect(await linkedQuoteRequests(base)).toBe(1), { timeout: 5_000, interval: 20 });

        const whileOff = await withModuleOff('projects', axis, () => createQuote({ baseQuoteRequestId: base }));
        const after = await createQuote({ baseQuoteRequestId: base });
        await vi.waitFor(async () => expect(await linkedQuoteRequests(after)).toBe(1), { timeout: 5_000, interval: 20 });
        expect(await linkedQuoteRequests(whileOff)).toBe(0);
      },
    );
  });
  describe('an order placed from a linked quote (223 FR-018, FR-047)', () => {
    const created: string[] = [];

    afterAll(async () => {
      await deleteProjects(h, created);
    });

    const sql = async (query: string, params: unknown[]) =>
      (await h.em().getConnection().execute(query, params)) as unknown[];

    it.each<OffStateAxis>(['deactivated', 'platform-unavailable'])(
      'is placed while %s, nothing is noted, and it does not join once the module is back',
      async (axis) => {
        await topUpStock(h.em(), [SEED_PRODUCT_101_ID]);
        const project = await createProject(h, { title: `Order while off ${axis}`, organizationIds: [TEST_ORGANIZATION_ID] });
        created.push(project.id);
        const quote = await acceptedQuoteRequest(h);
        const linked = await callProjects(h, 'POST', `/${project.id}/links`, { payload: { kind: 'quote_request', recordId: quote.id } });
        expect(linked.statusCode, linked.body).toBe(201);
        await convertQuoteRequestToCart(h, quote.id);

        const placed = await withModuleOff('projects', axis, () => whenOrderCreatedSettled(h, () => checkOutBasket(h)));
        expect(await sql(`select 1 from "orders" where "id" = ?`, [placed.id])).toHaveLength(1);
        expect(await sql(`select 1 from "project_order_joins" where "order_id" = ?`, [placed.id])).toEqual([]);

        await runWithoutTenantContext(() => h.container.resolve<() => Promise<void>>('projectsOrderJoinJob')());
        expect(
          await sql(`select 1 from "project_links" where "record_kind" = 'order' and "record_id" = ?`, [placed.id]),
        ).toEqual([]);
      },
    );
  });

  /**
   * `specs/223-project-value-and-parties/` FR-047 — Organization roles follow the
   * module's switch: their list and its writes are absent while off, a role cannot
   * be given or taken through the Project's Organizations, and the role a Project's
   * Organization holds is there, unchanged, when the module is back.
   */
  describe('Organization roles (223 FR-047)', () => {
    const ROLES = `${API}/organization-roles`;
    let projectId = '';
    let roleId = '';
    let otherRoleId = '';

    beforeAll(async () => {
      for (const name of ['Off-state role', 'Off-state other role']) {
        const response = await h.app.inject({
          method: 'POST',
          url: ROLES,
          cookies: admin,
          payload: { defaultName: `${name} ${Date.now()}`, name: { en: name } },
        });
        expect(response.statusCode, response.body).toBe(201);
        const id = (response.json() as { data: { id: string } }).data.id;
        if (roleId === '') roleId = id;
        else otherRoleId = id;
      }
      const project = await createProject(h, {
        title: 'Roles while off',
        organizationIds: [TEST_ORGANIZATION_ID],
        roles: [{ organizationId: TEST_ORGANIZATION_ID, roleId }],
      });
      projectId = project.id;
    });

    afterAll(async () => {
      await deleteProjects(h, [projectId]);
      await h
        .em()
        .getConnection()
        .execute(`delete from "project_organization_roles" where "id" = any(?::uuid[])`, [`{${roleId},${otherRoleId}}`]);
    });

    const heldRole = async (): Promise<string | null> =>
      (
        (await h
          .em()
          .getConnection()
          .execute(`select "role_id" from "project_organizations" where "project_id" = ?`, [projectId])) as Array<{ role_id: string | null }>
      )[0]!.role_id;

    it('the list and its writes are absent while off, and restored after', async () => {
      const write = (method: 'POST' | 'PATCH' | 'DELETE', url: string, payload: unknown = {}) => ({ method, url, cookies: admin, payload });
      await expectModuleAbsent(h, 'projects', {
        routes: [
          { url: ROLES, cookies: admin },
          write('POST', ROLES, { defaultName: '' }),
          write('PATCH', `${ROLES}/${ID}`, { defaultName: 'x' }),
          write('POST', `${ROLES}/${ID}/archive`),
          write('POST', `${ROLES}/${ID}/restore`),
          write('DELETE', `${ROLES}/${ID}`, undefined),
        ],
        adminPresence: { cookies: admin },
        settingWrite: { code: 'projects.visibility', value: 'everyone', cookies: admin },
      });
    });

    it.each<OffStateAxis>(['deactivated', 'platform-unavailable'])(
      'a role is neither given nor taken while %s, and the one held is there after',
      async (axis) => {
        await withModuleOff('projects', axis, async () => {
          for (const given of [otherRoleId, null]) {
            const response = await h.app.inject({
              method: 'PUT',
              url: `${API}/${projectId}/organizations`,
              cookies: admin,
              payload: { organizationIds: [TEST_ORGANIZATION_ID], roles: [{ organizationId: TEST_ORGANIZATION_ID, roleId: given }] },
            });
            expect(response.statusCode, response.body).toBe(503);
            expect((response.json() as { error: { code: string } }).error.code).toBe('MODULE_DISABLED');
            expect(await heldRole()).toBe(roleId);
          }
        });
        const back = await h.app.inject({ method: 'GET', url: `${API}/${projectId}`, cookies: admin });
        expect(back.statusCode, back.body).toBe(200);
        expect((back.json() as { data: ProjectDetail }).data.organizations).toEqual([
          expect.objectContaining({ id: TEST_ORGANIZATION_ID, role: expect.objectContaining({ id: roleId }) }),
        ]);
      },
    );
  });
});
