import { asValue } from 'awilix';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { ProjectDetailResponseSchema } from '@endora-commerce/contracts';
import {
  EntityExtensionLoaderRegistry,
  composeModules,
  createRootContainer,
} from '@endora-commerce/platform/composition';
import { createSchemaExtensionReads } from '@endora-commerce/platform/db';
import { EventBus } from '@endora-commerce/platform/events';
import { AuditLogEntry } from '@endora-commerce/platform/kernel';
import type { SchemaExtensionReads } from '@endora-commerce/platform/kernel';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { registryCache } from '../../../src/kernel/lifecycle/registry-cache.js';
import { TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';
import { seedCrmOrganization, seedCrmSalesRep } from '../../helpers/seed-crm.js';
import { callProjects, deleteProjects } from '../../integration/projects/helpers.js';

/**
 * `specs/193-admin-form-extensions/` WP-E2, T046 and T142 (FR-013, FR-015,
 * SC-001; D-300.1, D-300.65 – D-300.67) — the projects admin create and
 * update bodies carry `extensions`, and the routes hand them to
 * `projects.project.create` and `projects.project.update` alone, so a hook
 * module on the action receives its own slice inside the one transaction, and
 * a key no present hook module claims is refused before anything is written.
 * An `extensions`-only edit runs the update, under the body's `version`. The
 * detail read and the edit's answer serve `?extensions=` from an `adminReads`
 * side-table loader.
 *
 * The hook module is the `example` deployment's `command_hook_fixture`. A
 * Project's hook data carries ids only, so it cannot act on a marked title as
 * it does for an Organization: it acts only when it is handed a slice of its
 * own. Its "row" is the audit entry of its own Command,
 * `command_hook_fixture.observe`, which commits with the Project or not at
 * all; it notes a field, so the core entry names it under `extensions`.
 */

const FIXTURE = 'command_hook_fixture';
const CUSTOM_FIELDS_API = '/api/v1/admin/custom-fields';
const STAGES = [{ name: 'Design', color: '#3b82f6' }];

describe('extensions on the projects admin create and read (193 T046)', () => {
  let h: BackendServerHandle;
  const stamp = Date.now().toString().slice(-8);
  const created: string[] = [];

  const create = (payload: Record<string, unknown>) => callProjects(h, 'POST', '', { payload });
  const patch = (id: string, payload: Record<string, unknown>, query = '') => callProjects(h, 'PATCH', `/${id}${query}`, { payload });
  const read = (id: string, query = '') => callProjects(h, 'GET', `/${id}${query}`);
  const body = (title: string, extra: Record<string, unknown> = {}): Record<string, unknown> => ({
    title,
    organizationIds: [],
    stages: STAGES,
    ...extra,
  });
  const titled = async (title: string): Promise<string | null> => {
    const rows = (await h.em().getConnection().execute(`select "id" from "projects" where "title" = ?`, [title])) as Array<{ id: string }>;
    return rows[0]?.id ?? null;
  };
  const entriesFor = (objectId: string) => h.em().fork().find(AuditLogEntry, { objectId }, { orderBy: { actedAt: 'asc' } });
  const projectValueChangeCount = async (projectId: string): Promise<number> => {
    const rows = await h
      .em()
      .getConnection()
      .execute(`select count(*)::int as "count" from "project_value_changes" where "project_id" = ?`, [projectId]);
    return (rows as Array<{ count: number }>)[0]?.count as number;
  };
  const createdId = (res: { json: () => unknown }): string => {
    const id = ProjectDetailResponseSchema.parse(res.json()).data.id;
    created.push(id);
    return id;
  };

  async function withFixture<T>(enabled: boolean, run: () => Promise<T>): Promise<T> {
    const before = registryCache.enabledIds();
    registryCache.__setEnabledForTesting(enabled ? [...new Set([...before, FIXTURE])] : before.filter((id) => id !== FIXTURE));
    try {
      return await run();
    } finally {
      registryCache.__setEnabledForTesting([...before]);
    }
  }

  /** A Project custom field of this file's own, so the refusal below can name one; removed after. */
  const NOTE_KEY = `e2_note_${stamp}`;
  let noteDefinitionId: string | null = null;

  beforeAll(async () => {
    h = await setupBackendServer({ deployment: 'example' });
    const defined = await h.app.inject({
      method: 'POST',
      url: `${CUSTOM_FIELDS_API}/definitions`,
      cookies: { b2b_session: 'stub-admin-session' },
      payload: {
        entityType: 'project',
        key: NOTE_KEY,
        label: {},
        labelDefault: NOTE_KEY,
        valueType: 'text',
        required: false,
        sortOrder: 0,
        config: {},
        options: [],
      },
    });
    expect(defined.statusCode, defined.body).toBe(201);
    noteDefinitionId = (defined.json() as { data: { id: string } }).data.id;
  });

  afterAll(async () => {
    await deleteProjects(h, created);
    if (noteDefinitionId !== null) {
      await h.app.inject({
        method: 'DELETE',
        url: `${CUSTOM_FIELDS_API}/definitions/${noteDefinitionId}`,
        cookies: { b2b_session: 'stub-admin-session' },
      });
    }
    await teardownBackendServer(h);
  });

  describe('POST /api/v1/admin/projects', () => {
    it('writes the Project and the hook module’s row atomically, with one core entry naming the hook’s fields', async () => {
      const res = await withFixture(true, () => create(body(`Form ${stamp}`, { extensions: { [FIXTURE]: { note: 'kept' } } })));
      expect(res.statusCode, res.body).toBe(201);
      const id = createdId(res);

      const entries = await entriesFor(id);
      const core = entries.filter((entry) => entry.action === 'projects.project.create');
      expect(core).toHaveLength(1);
      expect(core[0]!.stateAfter).toMatchObject({
        extensions: { [FIXTURE]: { changedFields: ['x_command_hook_fixture_observed'] } },
      });
      const own = entries.find((entry) => entry.action === 'command_hook_fixture.observe');
      expect(own?.requestId).toBeTruthy();
      expect(own?.requestId).toBe(core[0]!.requestId);
      // Names, never values: the slice's value is in no entry.
      expect(JSON.stringify(entries.map((entry) => entry.stateAfter))).not.toContain('kept');
    });

    it('refuses a key no present hook module claims with 422 COMMAND_EXTENSION_UNCLAIMED, writing nothing', async () => {
      const title = `Unclaimed ${stamp}`;
      const res = await withFixture(true, () => create(body(title, { extensions: { nobody_here: { note: 'x' } } })));
      expect(res.statusCode, res.body).toBe(422);
      expect(res.json()).toMatchObject({ error: { code: 'COMMAND_EXTENSION_UNCLAIMED' } });
      expect(await titled(title)).toBeNull();
    });

    it('refuses the hook module’s own key while it is switched off — it claims nothing then (XVII)', async () => {
      const title = `Off ${stamp}`;
      const res = await withFixture(false, () => create(body(title, { extensions: { [FIXTURE]: { note: 'x' } } })));
      expect(res.statusCode, res.body).toBe(422);
      expect(res.json()).toMatchObject({ error: { code: 'COMMAND_EXTENSION_UNCLAIMED' } });
      expect(await titled(title)).toBeNull();
    });

    it('answers an empty extensions object exactly as a body without it', async () => {
      const res = await withFixture(true, () => create(body(`Plain ${stamp}`, { extensions: {} })));
      expect(res.statusCode, res.body).toBe(201);
      const id = createdId(res);
      const entries = await entriesFor(id);
      const core = entries.find((entry) => entry.action === 'projects.project.create');
      expect(core?.stateAfter).not.toHaveProperty('extensions');
      // Handed no slice, the fixture does nothing.
      expect(entries.some((entry) => entry.action === 'command_hook_fixture.observe')).toBe(false);
    });

    it('refuses a malformed extensions object at the boundary', async () => {
      const nine = Object.fromEntries(Array.from({ length: 9 }, (_, index) => [`acme_${index}`, {}]));
      for (const [index, extensions] of [nine, { 'Not-A-Module': {} }, ['acme_erp']].entries()) {
        const title = `Malformed ${stamp} ${index}`;
        const res = await create(body(title, { extensions }));
        expect(res.statusCode, JSON.stringify(extensions)).toBe(400);
        expect(await titled(title)).toBeNull();
      }
    });
  });

  describe('PATCH /api/v1/admin/projects/:id (D-300.65, D-300.66)', () => {
    let id: string;
    let version: number;

    beforeAll(async () => {
      const res = await create(body(`Edited ${stamp}`));
      expect(res.statusCode, res.body).toBe(201);
      const detail = ProjectDetailResponseSchema.parse(res.json()).data;
      id = detail.id;
      version = detail.version;
      created.push(id);
    });

    it('runs the update for an extensions-only edit: the version moves, the hook’s row commits, one entry names its field', async () => {
      const before = (await entriesFor(id)).length;
      const res = await withFixture(true, () => patch(id, { version, extensions: { [FIXTURE]: { note: 'kept' } } }));
      expect(res.statusCode, res.body).toBe(200);
      const answered = ProjectDetailResponseSchema.parse(res.json()).data;
      expect(answered.version).toBe(version + 1);

      const entries = await entriesFor(id);
      // Two entries and no more: the update's and the hook module's own.
      expect(entries.length - before).toBe(2);
      const updates = entries.filter((entry) => entry.action === 'projects.project.update');
      expect(updates).toHaveLength(1);
      expect(updates[0]!.stateAfter).toMatchObject({
        extensions: { [FIXTURE]: { changedFields: ['x_command_hook_fixture_observed'] } },
      });
      const own = entries.filter((entry) => entry.action === 'command_hook_fixture.observe' && entry.requestId === updates[0]!.requestId);
      expect(own).toHaveLength(1);
      // The hook was handed the edit's names: none, as the edit named no core field.
      expect(own[0]!.stateAfter).toMatchObject({ hookId: 'observe-project-update', changedFields: [] });
      expect(JSON.stringify(entries.map((entry) => entry.stateAfter))).not.toContain('kept');
    });

    it('answers 409 PROJECT_CHANGED to a second edit with the old version, writing nothing', async () => {
      const before = (await entriesFor(id)).length;
      const res = await withFixture(true, () => patch(id, { version, extensions: { [FIXTURE]: { note: 'late' } } }));
      expect(res.statusCode, res.body).toBe(409);
      expect(res.json()).toMatchObject({ error: { code: 'PROJECT_CHANGED' } });
      expect((await entriesFor(id)).length).toBe(before);
      version += 1;
    });

    it('a slot refusal on an edit that also changes custom fields and visibility leaves both unchanged', async () => {
      const res = await withFixture(true, () =>
        patch(id, {
          version,
          customFieldValues: { [NOTE_KEY]: 'changed' },
          visibility: 'everyone',
          extensions: { [FIXTURE]: { veto: true } },
        }),
      );
      expect(res.statusCode, res.body).toBe(409);
      expect(res.json()).toMatchObject({ error: { code: 'COMMAND_HOOK_FIXTURE_REFUSED' } });
      const detail = ProjectDetailResponseSchema.parse((await read(id)).json()).data;
      expect(detail.customFieldValues[NOTE_KEY]).toBeUndefined();
      expect(detail.visibility).toBe('inherit');
      expect(detail.version).toBe(version);
    });

    it('refuses a key no present hook module claims with 422 COMMAND_EXTENSION_UNCLAIMED, and nothing changes', async () => {
      const res = await withFixture(true, () => patch(id, { version, title: `Renamed ${stamp}`, extensions: { nobody_here: {} } }));
      expect(res.statusCode, res.body).toBe(422);
      expect(res.json()).toMatchObject({ error: { code: 'COMMAND_EXTENSION_UNCLAIMED' } });
      const detail = ProjectDetailResponseSchema.parse((await read(id)).json()).data;
      expect(detail.title).toBe(`Edited ${stamp}`);
      expect(detail.version).toBe(version);
    });

    it('writes as before with no extensions: an edit naming nothing runs no Command', async () => {
      const before = (await entriesFor(id)).length;
      const res = await patch(id, { version });
      expect(res.statusCode, res.body).toBe(200);
      expect(ProjectDetailResponseSchema.parse(res.json()).data.version).toBe(version);
      expect((await entriesFor(id)).length).toBe(before);
    });

    it('treats an empty extensions envelope as absent on an otherwise unchanged edit', async () => {
      const current = ProjectDetailResponseSchema.parse((await read(id)).json()).data;
      const historyBefore = (await read(id, '/history?limit=50')).json().data as unknown[];
      const entriesBefore = await entriesFor(id);
      const valueChangesBefore = await projectValueChangeCount(id);

      const res = await withFixture(true, () =>
        patch(id, {
          version: current.version,
          title: current.title,
          description: current.description,
          value: current.value,
          startOn: current.startOn,
          extensions: {},
        }),
      );

      expect(res.statusCode, res.body).toBe(200);
      expect(ProjectDetailResponseSchema.parse(res.json()).data.version).toBe(current.version);
      expect(await entriesFor(id)).toHaveLength(entriesBefore.length);
      expect((await read(id, '/history?limit=50')).json().data).toEqual(historyBefore);
      expect(await projectValueChangeCount(id)).toBe(valueChangesBefore);
    });

    it('keeps a non-empty extensions edit when the Project fields themselves are unchanged', async () => {
      const current = ProjectDetailResponseSchema.parse((await read(id)).json()).data;
      const entriesBefore = await entriesFor(id);

      const res = await withFixture(true, () =>
        patch(id, {
          version: current.version,
          title: current.title,
          description: current.description,
          value: current.value,
          startOn: current.startOn,
          // A slot value still counts as an edit when every host field is equal.
          extensions: { [FIXTURE]: { note: 'kept' } },
        }),
      );

      expect(res.statusCode, res.body).toBe(200);
      expect(ProjectDetailResponseSchema.parse(res.json()).data.version).toBe(current.version + 1);
      const entriesAfter = await entriesFor(id);
      expect(entriesAfter.length - entriesBefore.length).toBe(2);
      const updates = entriesAfter.filter((entry) => entry.action === 'projects.project.update');
      const previousUpdates = entriesBefore.filter((entry) => entry.action === 'projects.project.update');
      expect(updates).toHaveLength(previousUpdates.length + 1);
      expect(updates.at(-1)?.stateAfter).toMatchObject({
        extensions: { [FIXTURE]: { changedFields: ['x_command_hook_fixture_observed'] } },
      });
      const observations = entriesAfter.filter((entry) => entry.action === 'command_hook_fixture.observe');
      const previousObservations = entriesBefore.filter((entry) => entry.action === 'command_hook_fixture.observe');
      expect(observations).toHaveLength(previousObservations.length + 1);
    });
  });

  describe('GET /api/v1/admin/projects/:id?extensions= (D-300.1)', () => {
    const PROBE = 'acme_probe';
    let id: string;
    let present = true;
    const calls: string[][] = [];
    let probeReads: SchemaExtensionReads;

    beforeAll(async () => {
      const res = await create(body(`Read ${stamp}`));
      expect(res.statusCode, res.body).toBe(201);
      id = createdId(res);

      // A side-table module serving the Project in admin reads, composed as a
      // root composes one, read through the platform's own attachment.
      const registry = new EntityExtensionLoaderRegistry({
        declarations: [{ moduleId: PROBE, entity: 'projects.Project', table: `${PROBE}_refs` }],
      });
      composeModules(
        [
          {
            id: PROBE,
            version: '1.0.0',
            registerModule: (ctx) =>
              ctx.entityExtensionLoaders([
                {
                  host: 'projects.Project',
                  schema: z.object({ erpCode: z.string() }),
                  adminReads: true,
                  load: async (ids) => {
                    calls.push([...ids]);
                    return new Map(ids.map((candidate) => [candidate, { erpCode: `ERP-${candidate.slice(0, 4)}` }]));
                  },
                },
              ]),
          },
        ],
        {
          container: createRootContainer(),
          eventBus: new EventBus(),
          log: { info: () => {}, warn: () => {}, error: () => {} },
          entityExtensionLoaderRegistry: registry,
        },
      );
      probeReads = createSchemaExtensionReads({
        permissionChecker: () => undefined,
        declarations: () => [],
        state: { isPresent: (moduleId) => moduleId !== PROBE || present },
        loaders: registry,
      });
    });

    async function withProbe<T>(run: () => Promise<T>): Promise<T> {
      const kernel = h.container.resolve<SchemaExtensionReads>('schemaExtensionReads');
      h.container.register({ schemaExtensionReads: asValue(probeReads) });
      try {
        return await run();
      } finally {
        h.container.register({ schemaExtensionReads: asValue(kernel) });
      }
    }

    it('answers the requested module’s loader value, once per response', async () => {
      calls.length = 0;
      const res = await withProbe(() => read(id, `?extensions=${PROBE}`));
      expect(res.statusCode, res.body).toBe(200);
      const { data } = ProjectDetailResponseSchema.parse(res.json());
      expect(data.extensions).toEqual({ [PROBE]: { erpCode: `ERP-${id.slice(0, 4)}` } });
      expect(calls).toEqual([[id]]);
    });

    it('omits a module that is off, or that serves nothing here', async () => {
      present = false;
      try {
        const off = await withProbe(() => read(id, `?extensions=${PROBE}`));
        expect(ProjectDetailResponseSchema.parse(off.json()).data.extensions).toEqual({});
      } finally {
        present = true;
      }
      const unknown = await withProbe(() => read(id, '?extensions=nobody_here'));
      expect(ProjectDetailResponseSchema.parse(unknown.json()).data.extensions).toEqual({});
    });

    it('answers exactly as before without the parameter', async () => {
      calls.length = 0;
      const res = await withProbe(() => read(id));
      expect(res.statusCode, res.body).toBe(200);
      expect(res.json().data).not.toHaveProperty('extensions');
      expect(calls).toEqual([]);
    });

    it('answers the PATCH with the requested modules’ values too, so a slot save shows what it saved (D-300.67)', async () => {
      const current = ProjectDetailResponseSchema.parse((await read(id)).json()).data;
      calls.length = 0;
      const res = await withProbe(() => patch(id, { version: current.version, startOn: '2027-02-01' }, `?extensions=${PROBE}`));
      expect(res.statusCode, res.body).toBe(200);
      const { data } = ProjectDetailResponseSchema.parse(res.json());
      expect(data.startOn).toBe('2027-02-01');
      expect(data.extensions).toEqual({ [PROBE]: { erpCode: `ERP-${id.slice(0, 4)}` } });
      expect(calls).toEqual([[id]]);
    });

    it('refuses a malformed list on the PATCH before anything is written', async () => {
      const current = ProjectDetailResponseSchema.parse((await read(id)).json()).data;
      const res = await patch(id, { version: current.version, startOn: '2027-03-01' }, '?extensions=Not-A-Module');
      expect(res.statusCode, res.body).toBe(400);
      expect(ProjectDetailResponseSchema.parse((await read(id)).json()).data.startOn).not.toBe('2027-03-01');
    });

    it('refuses a malformed list with 400', async () => {
      const res = await read(id, '?extensions=Not-A-Module');
      expect(res.statusCode, res.body).toBe(400);
    });

    it('answers 404 for a Project of an Organization out of the reader’s reach, and its loader never sees the id (XI)', async () => {
      const other = await seedCrmOrganization(h.em(), `Elsewhere ${stamp}`);
      const reader = await seedCrmSalesRep(h.em(), [TEST_ORGANIZATION_ID], ['projects:read']);
      try {
        // Seen by everyone who may read Projects, so only the Organization reach refuses it.
        const res = await create(body(`Foreign ${stamp}`, { organizationIds: [other], visibility: 'everyone' }));
        expect(res.statusCode, res.body).toBe(201);
        const foreign = createdId(res);
        calls.length = 0;
        const refused = await withProbe(() =>
          callProjects(h, 'GET', `/${foreign}?extensions=${PROBE}`, { cookies: reader.cookies }),
        );
        expect(refused.statusCode, refused.body).toBe(404);
        expect(refused.json()).toMatchObject({ error: { code: 'PROJECT_NOT_FOUND' } });
        expect(calls.flat()).not.toContain(foreign);
      } finally {
        reader.undo();
      }
    });

    it('still answers 404 for a Project that does not exist, before any loader runs', async () => {
      calls.length = 0;
      const res = await withProbe(() => read('00000000-0000-4000-8000-0000001930ff', `?extensions=${PROBE}`));
      expect(res.statusCode).toBe(404);
      expect(calls).toEqual([]);
    });
  });
});
