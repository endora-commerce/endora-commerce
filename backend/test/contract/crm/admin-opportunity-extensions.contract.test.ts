import { asValue } from 'awilix';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { OpportunityDetailResponseSchema } from '@endora-commerce/contracts';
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
import { TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';
import {
  CRM_ADMIN,
  CRM_API,
  restoreDefaultCrmWorkflow,
  seedCrmOrganization,
  seedCrmSalesRep,
} from '../../helpers/seed-crm.js';
import { CrmOpportunity } from '../../helpers/package-entities.js';
import { registryCache } from '../../../src/kernel/lifecycle/registry-cache.js';

/**
 * `specs/193-admin-form-extensions/` WP-E4, T050 (FR-013, FR-015, D-300.1) —
 * the crm admin create and update bodies carry `extensions`, and the routes
 * hand it to the Command unchanged, so a hook module on the action receives
 * its own slice inside the one transaction, and a key no present hook module
 * claims is refused before anything is written. The detail read serves
 * `?extensions=` from an `adminReads` side-table loader.
 *
 * The hook module is the `example` deployment's `command_hook_fixture`, which
 * hooks `crm.opportunity.create` and `crm.opportunity.update` and acts on a
 * marked title. Its "row" is the audit entry of its own Command,
 * `command_hook_fixture.observe`, which commits with the Opportunity or not at
 * all; it notes a field, so the core entry names it under `extensions`.
 */

const FIXTURE = 'command_hook_fixture';
const MARKER = 'CMDHOOK ';

describe('extensions on the crm opportunity admin writes and read (193 T050)', () => {
  let h: BackendServerHandle;
  const stamp = Date.now().toString().slice(-8);

  const create = (payload: Record<string, unknown>) =>
    h.app.inject({ method: 'POST', url: `${CRM_API}/opportunities`, cookies: CRM_ADMIN, payload });
  const patch = (id: string, payload: Record<string, unknown>) =>
    h.app.inject({ method: 'PATCH', url: `${CRM_API}/opportunities/${id}`, cookies: CRM_ADMIN, payload });
  const read = (id: string, query = '') =>
    h.app.inject({ method: 'GET', url: `${CRM_API}/opportunities/${id}${query}`, cookies: CRM_ADMIN });

  const body = (title: string, extra: Record<string, unknown> = {}): Record<string, unknown> => ({
    title,
    organizationId: TEST_ORGANIZATION_ID,
    currency: 'PLN',
    ...extra,
  });
  const titled = (title: string) => h.em().fork().findOne(CrmOpportunity, { title });
  const entriesFor = (objectId: string) =>
    h.em().fork().find(AuditLogEntry, { objectId }, { orderBy: { actedAt: 'asc' } });

  async function withFixture<T>(enabled: boolean, run: () => Promise<T>): Promise<T> {
    const before = registryCache.enabledIds();
    registryCache.__setEnabledForTesting(
      enabled ? [...new Set([...before, FIXTURE])] : before.filter((id) => id !== FIXTURE),
    );
    try {
      return await run();
    } finally {
      registryCache.__setEnabledForTesting([...before]);
    }
  }

  beforeAll(async () => {
    h = await setupBackendServer({ deployment: 'example' });
    await restoreDefaultCrmWorkflow(h.em());
  });

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  describe('POST /api/v1/admin/crm/opportunities', () => {
    it('writes the Opportunity and the hook module’s row atomically, with one core entry naming the hook’s fields', async () => {
      const title = `${MARKER}Form ${stamp}`;
      const res = await withFixture(true, () => create(body(title, { extensions: { [FIXTURE]: { note: 'kept' } } })));
      expect(res.statusCode, res.body).toBe(201);
      const opportunity = await titled(title);
      expect(opportunity).not.toBeNull();

      const entries = await entriesFor(opportunity!.id);
      const core = entries.filter((entry) => entry.action === 'crm.opportunity.create');
      expect(core).toHaveLength(1);
      expect(core[0]!.stateAfter).toMatchObject({
        extensions: { [FIXTURE]: { changedFields: ['x_command_hook_fixture_observed'] } },
      });
      const own = entries.find((entry) => entry.action === 'command_hook_fixture.observe');
      expect(own?.stateAfter).toMatchObject({ hookId: 'observe-opportunity-create', extension: true });
      expect(own?.requestId).toBeTruthy();
      expect(own?.requestId).toBe(core[0]!.requestId);
      // Names, never values: the slice's value is in no entry.
      expect(JSON.stringify(entries.map((entry) => entry.stateAfter))).not.toContain('kept');
    });

    it('refuses a key no present hook module claims with 422 COMMAND_EXTENSION_UNCLAIMED, writing nothing', async () => {
      const title = `${MARKER}Unclaimed ${stamp}`;
      const res = await withFixture(true, () => create(body(title, { extensions: { nobody_here: { note: 'x' } } })));
      expect(res.statusCode, res.body).toBe(422);
      expect(res.json()).toMatchObject({ error: { code: 'COMMAND_EXTENSION_UNCLAIMED' } });
      expect(await titled(title)).toBeNull();
    });

    it('refuses the hook module’s own key while it is switched off — it claims nothing then (XVII)', async () => {
      const title = `${MARKER}Off ${stamp}`;
      const res = await withFixture(false, () => create(body(title, { extensions: { [FIXTURE]: { note: 'x' } } })));
      expect(res.statusCode, res.body).toBe(422);
      expect(res.json()).toMatchObject({ error: { code: 'COMMAND_EXTENSION_UNCLAIMED' } });
      expect(await titled(title)).toBeNull();
    });

    it('answers an empty extensions object exactly as a body without it', async () => {
      const title = `Plain ${stamp}`;
      const res = await withFixture(true, () => create(body(title, { extensions: {} })));
      expect(res.statusCode, res.body).toBe(201);
      const opportunity = await titled(title);
      const core = (await entriesFor(opportunity!.id)).find((entry) => entry.action === 'crm.opportunity.create');
      expect(core?.stateAfter).not.toHaveProperty('extensions');
    });

    it('refuses a malformed extensions object at the boundary', async () => {
      const nine = Object.fromEntries(Array.from({ length: 9 }, (_, index) => [`acme_${index}`, {}]));
      for (const extensions of [nine, { 'Not-A-Module': {} }, ['acme_erp']]) {
        const title = `Malformed ${stamp} ${JSON.stringify(extensions).length}`;
        const res = await create(body(title, { extensions }));
        expect(res.statusCode, JSON.stringify(extensions)).toBe(400);
        expect(await titled(title)).toBeNull();
      }
    });
  });

  describe('PATCH /api/v1/admin/crm/opportunities/:id', () => {
    let id: string;
    const title = `${MARKER}Patched ${stamp}`;

    beforeAll(async () => {
      const res = await create(body(title));
      expect(res.statusCode, res.body).toBe(201);
      id = OpportunityDetailResponseSchema.parse(res.json()).data.id;
    });

    it('hands extensions to crm.opportunity.update: the hook module’s row commits with the edit, in one entry', async () => {
      const res = await withFixture(true, () =>
        patch(id, { expectedCloseDate: '2027-01-31', extensions: { [FIXTURE]: { note: 'kept' } } }),
      );
      expect(res.statusCode, res.body).toBe(200);
      const updates = (await entriesFor(id)).filter((entry) => entry.action === 'crm.opportunity.update');
      expect(updates).toHaveLength(1);
      expect(updates[0]!.stateAfter).toMatchObject({
        extensions: { [FIXTURE]: { changedFields: ['x_command_hook_fixture_observed'] } },
      });
      const own = (await entriesFor(id)).filter((entry) => entry.action === 'command_hook_fixture.observe');
      expect(own.map((entry) => entry.stateAfter)).toContainEqual(
        expect.objectContaining({ hookId: 'observe-opportunity-update', extension: true }),
      );
    });

    it('saves a slot value alone: an edit that changes no field of the Opportunity still reaches the hooks', async () => {
      const observedBefore = (await entriesFor(id)).filter((entry) => entry.action === 'command_hook_fixture.observe').length;
      const before = (await entriesFor(id)).filter((entry) => entry.action === 'crm.opportunity.update').length;
      const res = await withFixture(true, () => patch(id, { extensions: { [FIXTURE]: { note: 'again' } } }));
      expect(res.statusCode, res.body).toBe(200);
      const entries = await entriesFor(id);
      const updates = entries.filter((entry) => entry.action === 'crm.opportunity.update');
      expect(updates).toHaveLength(before + 1);
      // The one entry of the slot-only edit names the hook's write, and nothing of the Opportunity.
      expect(updates.at(-1)!.stateAfter).toMatchObject({
        extensions: { [FIXTURE]: { changedFields: ['x_command_hook_fixture_observed'] } },
      });
      expect((updates.at(-1)!.stateAfter as { changedFields?: unknown } | null)?.changedFields ?? []).toEqual([]);
      const observed = entries.filter((entry) => entry.action === 'command_hook_fixture.observe');
      expect(observed).toHaveLength(observedBefore + 1);
      expect(observed.at(-1)!.stateAfter).toMatchObject({ hookId: 'observe-opportunity-update', extension: true });
      expect(observed.at(-1)!.requestId).toBe(updates.at(-1)!.requestId);
    });

    it('serialises two slot saves under one version: the second answers 409, and the version moves on an extensions-only write (§4)', async () => {
      const read = await h.app.inject({ method: 'GET', url: `${CRM_API}/opportunities/${id}`, cookies: CRM_ADMIN });
      const version = OpportunityDetailResponseSchema.parse(read.json()).data.version;
      const save = (note: string) =>
        withFixture(true, () =>
          h.app.inject({
            method: 'PATCH',
            url: `${CRM_API}/opportunities/${id}`,
            cookies: CRM_ADMIN,
            headers: { 'if-match': `"${version}"` },
            payload: { extensions: { [FIXTURE]: { [note]: 'x' } } },
          }),
        );
      const first = await save('first');
      expect(first.statusCode, first.body).toBe(200);
      expect(OpportunityDetailResponseSchema.parse(first.json()).data.version).toBe(version + 1);
      const second = await save('second');
      expect(second.statusCode, second.body).toBe(409);
      expect(second.json()).toMatchObject({ error: { code: 'VERSION_CONFLICT' } });
    });

    it('refuses an unclaimed key, and nothing changes', async () => {
      const res = await withFixture(true, () =>
        patch(id, { expectedCloseDate: '2027-06-30', extensions: { nobody_here: { note: 'x' } } }),
      );
      expect(res.statusCode, res.body).toBe(422);
      expect(res.json()).toMatchObject({ error: { code: 'COMMAND_EXTENSION_UNCLAIMED' } });
      const opportunity = await h.em().fork().findOne(CrmOpportunity, { id });
      expect(opportunity?.expectedCloseDate).toBe('2027-01-31');
    });

    it('keeps the update body strict: an immutable field is still refused beside extensions', async () => {
      const res = await patch(id, { currency: 'EUR', extensions: {} });
      expect(res.statusCode, res.body).toBe(400);
    });
  });

  describe('GET /api/v1/admin/crm/opportunities/:id?extensions= (D-300.1)', () => {
    const PROBE = 'acme_probe';
    let id: string;
    let present = true;
    const calls: string[][] = [];
    let probeReads: SchemaExtensionReads;

    beforeAll(async () => {
      const res = await create(body(`Read ${stamp}`));
      expect(res.statusCode, res.body).toBe(201);
      id = OpportunityDetailResponseSchema.parse(res.json()).data.id;

      // A side-table module serving the Opportunity in admin reads, composed
      // as a root composes one, read through the platform's own attachment.
      const registry = new EntityExtensionLoaderRegistry({
        declarations: [{ moduleId: PROBE, entity: 'crm.CrmOpportunity', table: `${PROBE}_refs` }],
      });
      composeModules(
        [
          {
            id: PROBE,
            version: '1.0.0',
            registerModule: (ctx) =>
              ctx.entityExtensionLoaders([
                {
                  host: 'crm.CrmOpportunity',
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
      const { data } = OpportunityDetailResponseSchema.parse(res.json());
      expect(data.extensions).toEqual({ [PROBE]: { erpCode: `ERP-${id.slice(0, 4)}` } });
      expect(calls).toEqual([[id]]);
    });

    it('omits a module that is off, or that serves nothing here', async () => {
      present = false;
      try {
        const off = await withProbe(() => read(id, `?extensions=${PROBE}`));
        expect(OpportunityDetailResponseSchema.parse(off.json()).data.extensions).toEqual({});
      } finally {
        present = true;
      }
      const unknown = await withProbe(() => read(id, '?extensions=nobody_here'));
      expect(OpportunityDetailResponseSchema.parse(unknown.json()).data.extensions).toEqual({});
    });

    it('answers the PATCH with the requested modules’ values too, so an inline save shows what it saved (§4)', async () => {
      calls.length = 0;
      const res = await withProbe(() =>
        h.app.inject({
          method: 'PATCH',
          url: `${CRM_API}/opportunities/${id}?extensions=${PROBE}`,
          cookies: CRM_ADMIN,
          payload: { expectedCloseDate: '2027-02-28' },
        }),
      );
      expect(res.statusCode, res.body).toBe(200);
      const { data } = OpportunityDetailResponseSchema.parse(res.json());
      expect(data.expectedCloseDate).toBe('2027-02-28');
      expect(data.extensions).toEqual({ [PROBE]: { erpCode: `ERP-${id.slice(0, 4)}` } });
      expect(calls).toEqual([[id]]);
    });

    it('refuses a malformed ?extensions= on the PATCH before anything is written', async () => {
      const res = await h.app.inject({
        method: 'PATCH',
        url: `${CRM_API}/opportunities/${id}?extensions=Not-A-Module`,
        cookies: CRM_ADMIN,
        payload: { expectedCloseDate: '2027-03-31' },
      });
      expect(res.statusCode, res.body).toBe(400);
      expect((await h.em().fork().findOne(CrmOpportunity, { id }))?.expectedCloseDate).not.toBe('2027-03-31');
    });

    it('answers exactly as before without the parameter', async () => {
      calls.length = 0;
      const res = await withProbe(() => read(id));
      expect(res.statusCode, res.body).toBe(200);
      expect(res.json().data).not.toHaveProperty('extensions');
      expect(calls).toEqual([]);
    });

    it('still answers 404 for an Opportunity that does not exist, before any loader runs', async () => {
      calls.length = 0;
      const res = await withProbe(() => read('00000000-0000-4000-8000-0000001930ff', `?extensions=${PROBE}`));
      expect(res.statusCode).toBe(404);
      expect(calls).toEqual([]);
    });

    it('answers 404 for an Opportunity of another tenant’s scope, and its loader never sees the id', async () => {
      // An Organization the representative below does not reach: another representative holds it.
      const other = await seedCrmOrganization(h.em(), `Elsewhere ${stamp}`);
      const holder = await seedCrmSalesRep(h.em(), [other], ['crm:read', 'crm:write']);
      const reader = await seedCrmSalesRep(h.em(), [TEST_ORGANIZATION_ID], ['crm:read']);
      try {
        const created = await create(body(`Foreign ${stamp}`, { organizationId: other }));
        expect(created.statusCode, created.body).toBe(201);
        const foreign = OpportunityDetailResponseSchema.parse(created.json()).data.id;
        calls.length = 0;
        const res = await withProbe(() =>
          h.app.inject({ method: 'GET', url: `${CRM_API}/opportunities/${foreign}?extensions=${PROBE}`, cookies: reader.cookies }),
        );
        expect(res.statusCode, res.body).toBe(404);
        expect(calls.flat()).not.toContain(foreign);
      } finally {
        holder.undo();
        reader.undo();
      }
    });
  });
});
