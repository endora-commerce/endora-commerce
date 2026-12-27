import { asValue } from 'awilix';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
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

/**
 * `specs/193-admin-form-extensions/` WP-P2 (FR-013, FR-015, FR-127; owner
 * ruling A on #2083) — the admin product create and `PATCH` bodies carry
 * `extensions`, and the routes hand them to `product.create` and
 * `product.update`, so a hook module on the action receives its own slice
 * inside the one transaction, and a key no present hook module claims is
 * refused before anything is written. An `extensions`-only `PATCH` runs
 * `product.update` under the body's `version` and moves it, as D-300.65 rules
 * for projects; the answer names the version it moved to, for the editor's
 * next write. The detail read and the `PATCH`'s answer serve `?extensions=`
 * from an `adminReads` side-table loader.
 *
 * The hook module is the `example` deployment's `command_hook_fixture`. It
 * acts on a product only when it is handed a slice of its own; its "row" is
 * the audit entry of its own Command, `command_hook_fixture.observe`, which
 * commits with the product or not at all, and it notes a field, so the core
 * entry names it under `extensions`. Slot values are the product's, at Global
 * (FR-127): the Global write is the only one that carries them.
 */

const FIXTURE = 'command_hook_fixture';
const PRODUCTS = '/api/v1/admin/catalog/products';
const ADMIN = { b2b_session: 'stub-admin-session' };
const SLOT_FIELD = 'x_command_hook_fixture_observed';

interface Answer {
  readonly data: { readonly id: string; readonly name: string; readonly extensions?: unknown };
  readonly version?: string;
}

describe('extensions on the catalog admin product create, update and read (193 WP-P2, FR-127)', () => {
  let h: BackendServerHandle;
  const stamp = Date.now().toString().slice(-8);

  const call = (method: 'GET' | 'POST' | 'PATCH', path: string, payload?: Record<string, unknown>) =>
    h.app.inject({ method, url: `${PRODUCTS}${path}`, cookies: ADMIN, ...(payload === undefined ? {} : { payload }) });
  const body = (sku: string, extra: Record<string, unknown> = {}): Record<string, unknown> => ({
    sku,
    type: 'simple',
    name: `Slot probe ${sku}`,
    description: null,
    categoryIds: [],
    attributeValues: {},
    visibility: 'public',
    ...extra,
  });
  const bySku = async (sku: string): Promise<string | null> => {
    const rows = (await h.em().getConnection().execute(`select "id" from "products" where "sku" = ?`, [sku])) as Array<{ id: string }>;
    return rows[0]?.id ?? null;
  };
  const nameOf = async (id: string): Promise<string> => {
    const rows = (await h.em().getConnection().execute(`select "name" from "products" where "id" = ?`, [id])) as Array<{ name: string }>;
    return rows[0]!.name;
  };
  /** The editor's version token, as the editor reads it. */
  const versionOf = async (id: string): Promise<string> => {
    const res = await call('GET', `/${id}/scoped-values`);
    expect(res.statusCode, res.body).toBe(200);
    return (res.json() as { data: { version: string } }).data.version;
  };
  const entriesFor = (objectId: string) => h.em().fork().find(AuditLogEntry, { objectId }, { orderBy: { actedAt: 'asc' } });
  const createdId = (res: { json: () => unknown }): string => (res.json() as Answer).data.id;

  async function withFixture<T>(enabled: boolean, run: () => Promise<T>): Promise<T> {
    const before = registryCache.enabledIds();
    registryCache.__setEnabledForTesting(enabled ? [...new Set([...before, FIXTURE])] : before.filter((id) => id !== FIXTURE));
    try {
      return await run();
    } finally {
      registryCache.__setEnabledForTesting([...before]);
    }
  }

  beforeAll(async () => {
    h = await setupBackendServer({ deployment: 'example' });
  });

  afterAll(async () => {
    // The products stay, under SKUs of this run's own, as the other catalog contract tests' do.
    if (h) await teardownBackendServer(h);
  });

  describe('POST /api/v1/admin/catalog/products', () => {
    it('writes the product and the hook module’s row atomically, with one core entry naming the slot field', async () => {
      const res = await withFixture(true, () => call('POST', '', body(`EXT-C-${stamp}`, { extensions: { [FIXTURE]: { note: 'kept' } } })));
      expect(res.statusCode, res.body).toBe(201);
      const id = createdId(res);

      const entries = await entriesFor(id);
      const core = entries.filter((entry) => entry.action === 'product.create');
      expect(core).toHaveLength(1);
      expect(core[0]!.stateAfter).toMatchObject({ extensions: { [FIXTURE]: { changedFields: [SLOT_FIELD] } } });
      const own = entries.filter((entry) => entry.action === 'command_hook_fixture.observe');
      expect(own).toHaveLength(1);
      expect(own[0]!.requestId).toBe(core[0]!.requestId);
      expect(own[0]!.stateAfter).toMatchObject({ hookId: 'observe-product-create', extension: true });
      // Names, never values: the slice's value is in no entry.
      expect(JSON.stringify(entries.map((entry) => entry.stateAfter))).not.toContain('kept');
    });

    it('refuses a key no present hook module claims with 422 COMMAND_EXTENSION_UNCLAIMED, writing nothing', async () => {
      const sku = `EXT-U-${stamp}`;
      const res = await withFixture(true, () => call('POST', '', body(sku, { extensions: { nobody_here: { note: 'x' } } })));
      expect(res.statusCode, res.body).toBe(422);
      expect(res.json()).toMatchObject({ error: { code: 'COMMAND_EXTENSION_UNCLAIMED' } });
      expect(await bySku(sku)).toBeNull();
    });

    it('refuses a malformed extensions object at the boundary', async () => {
      const nine = Object.fromEntries(Array.from({ length: 9 }, (_, index) => [`acme_${index}`, {}]));
      for (const [index, extensions] of [nine, { 'Not-A-Module': {} }, ['acme_pim']].entries()) {
        const sku = `EXT-M-${stamp}-${index}`;
        const res = await call('POST', '', body(sku, { extensions }));
        expect(res.statusCode, JSON.stringify(extensions)).toBe(400);
        expect(await bySku(sku)).toBeNull();
      }
    });
  });

  describe('PATCH /api/v1/admin/catalog/products/:id', () => {
    let id: string;
    const original = `Slot probe EXT-P-${stamp}`;

    beforeAll(async () => {
      const res = await call('POST', '', body(`EXT-P-${stamp}`));
      expect(res.statusCode, res.body).toBe(201);
      id = createdId(res);
    });

    it('writes a core change and the slot in one update, one entry naming both', async () => {
      const before = (await entriesFor(id)).length;
      const version = await versionOf(id);
      const res = await withFixture(true, () => call('PATCH', `/${id}`, { name: `${original} (renamed)`, version, extensions: { [FIXTURE]: { note: 'kept' } } }));
      expect(res.statusCode, res.body).toBe(200);
      expect((res.json() as Answer).data.name).toBe(`${original} (renamed)`);

      const entries = (await entriesFor(id)).slice(before);
      const updates = entries.filter((entry) => entry.action === 'product.update');
      expect(updates).toHaveLength(1);
      expect(updates[0]!.stateAfter).toMatchObject({
        changedFields: ['name'],
        extensions: { [FIXTURE]: { changedFields: [SLOT_FIELD] } },
      });
      const own = entries.filter((entry) => entry.action === 'command_hook_fixture.observe');
      expect(own).toHaveLength(1);
      expect(own[0]!.requestId).toBe(updates[0]!.requestId);
      expect(own[0]!.stateAfter).toMatchObject({ hookId: 'observe-product-update', changedFields: ['name'] });
      expect(JSON.stringify(entries.map((entry) => entry.stateAfter))).not.toContain('kept');
    });

    it('runs the update for an extensions-only PATCH: the version moves, the hook’s row commits, one entry names its field alone', async () => {
      const before = (await entriesFor(id)).length;
      const version = await versionOf(id);
      const res = await withFixture(true, () => call('PATCH', `/${id}`, { version, extensions: { [FIXTURE]: { note: 'kept' } } }));
      expect(res.statusCode, res.body).toBe(200);
      const answered = res.json() as Answer;
      // The answer names the version the write moved to — what the editor sends next.
      expect(answered.version).toBe(await versionOf(id));
      expect(answered.version).not.toBe(version);

      const entries = (await entriesFor(id)).slice(before);
      // Two entries and no more: the update's and the hook module's own.
      expect(entries).toHaveLength(2);
      const update = entries.find((entry) => entry.action === 'product.update')!;
      // The product's own part changed nothing: the entry is the hook's alone (names only).
      expect(update.stateAfter).toEqual({ extensions: { [FIXTURE]: { changedFields: [SLOT_FIELD] } } });
      const own = entries.find((entry) => entry.action === 'command_hook_fixture.observe')!;
      expect(own.stateAfter).toMatchObject({ hookId: 'observe-product-update', changedFields: [] });
    });

    it('answers 409 VERSION_CONFLICT to an extensions-only PATCH under an old version, writing nothing', async () => {
      const stale = await versionOf(id);
      await call('PATCH', `/${id}`, { name: `${original} (moved on)` });
      const before = (await entriesFor(id)).length;
      const res = await withFixture(true, () => call('PATCH', `/${id}`, { version: stale, extensions: { [FIXTURE]: { note: 'late' } } }));
      expect(res.statusCode, res.body).toBe(409);
      expect(res.json()).toMatchObject({ error: { code: 'VERSION_CONFLICT' } });
      expect((await entriesFor(id)).length).toBe(before);
    });

    it('a slot refusal rolls the whole update back: the core change, the version and the hook’s row', async () => {
      const name = await nameOf(id);
      const version = await versionOf(id);
      const before = (await entriesFor(id)).length;
      const res = await withFixture(true, () => call('PATCH', `/${id}`, { name: `${name} (vetoed)`, version, extensions: { [FIXTURE]: { veto: true } } }));
      expect(res.statusCode, res.body).toBe(409);
      expect(res.json()).toMatchObject({ error: { code: 'COMMAND_HOOK_FIXTURE_REFUSED' } });
      expect(await nameOf(id)).toBe(name);
      expect(await versionOf(id)).toBe(version);
      expect((await entriesFor(id)).length).toBe(before);
    });

    it('refuses a key no present hook module claims with 422 COMMAND_EXTENSION_UNCLAIMED, and nothing changes', async () => {
      const name = await nameOf(id);
      const version = await versionOf(id);
      const res = await withFixture(true, () => call('PATCH', `/${id}`, { name: `${name} (unclaimed)`, version, extensions: { nobody_here: {} } }));
      expect(res.statusCode, res.body).toBe(422);
      expect(res.json()).toMatchObject({ error: { code: 'COMMAND_EXTENSION_UNCLAIMED' } });
      expect(await nameOf(id)).toBe(name);
      expect(await versionOf(id)).toBe(version);
    });

    it('refuses the hook module’s own key while it is switched off — it claims nothing then (XVII)', async () => {
      const version = await versionOf(id);
      const res = await withFixture(false, () => call('PATCH', `/${id}`, { version, extensions: { [FIXTURE]: { note: 'x' } } }));
      expect(res.statusCode, res.body).toBe(422);
      expect(res.json()).toMatchObject({ error: { code: 'COMMAND_EXTENSION_UNCLAIMED' } });
      expect(await versionOf(id)).toBe(version);
    });

    it('writes as before with no extensions: no entry names the hook module, and the hook writes nothing', async () => {
      const name = await nameOf(id);
      const before = (await entriesFor(id)).length;
      const res = await withFixture(true, () => call('PATCH', `/${id}`, { name: `${name} (plain)` }));
      expect(res.statusCode, res.body).toBe(200);
      const entries = (await entriesFor(id)).slice(before);
      expect(entries.map((entry) => entry.action)).toEqual(['product.update']);
      expect(entries[0]!.stateAfter).not.toHaveProperty('extensions');
    });
  });

  describe('GET and PATCH /api/v1/admin/catalog/products/:id?extensions= (D-300.1)', () => {
    const PROBE = 'acme_probe';
    let id: string;
    let present = true;
    const calls: string[][] = [];
    let probeReads: SchemaExtensionReads;

    beforeAll(async () => {
      const res = await call('POST', '', body(`EXT-R-${stamp}`));
      expect(res.statusCode, res.body).toBe(201);
      id = createdId(res);

      // A side-table module serving the product in admin reads, composed as a
      // root composes one, read through the platform's own attachment.
      const registry = new EntityExtensionLoaderRegistry({
        declarations: [{ moduleId: PROBE, entity: 'catalog.Product', table: `${PROBE}_refs` }],
      });
      composeModules(
        [
          {
            id: PROBE,
            version: '1.0.0',
            registerModule: (ctx) =>
              ctx.entityExtensionLoaders([
                {
                  host: 'catalog.Product',
                  schema: z.object({ erpName: z.string() }),
                  adminReads: true,
                  load: async (ids) => {
                    calls.push([...ids]);
                    return new Map(ids.map((candidate) => [candidate, { erpName: `ERP-${candidate.slice(0, 4)}` }]));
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
      const res = await withProbe(() => call('GET', `/${id}?extensions=${PROBE}`));
      expect(res.statusCode, res.body).toBe(200);
      expect((res.json() as Answer).data.extensions).toEqual({ [PROBE]: { erpName: `ERP-${id.slice(0, 4)}` } });
      expect(calls).toEqual([[id]]);
    });

    it('omits a module that is off, or that serves nothing here', async () => {
      present = false;
      try {
        const off = await withProbe(() => call('GET', `/${id}?extensions=${PROBE}`));
        expect((off.json() as Answer).data.extensions).toEqual({});
      } finally {
        present = true;
      }
      const unknown = await withProbe(() => call('GET', `/${id}?extensions=nobody_here`));
      expect((unknown.json() as Answer).data.extensions).toEqual({});
    });

    it('answers exactly as before without the parameter', async () => {
      calls.length = 0;
      const res = await withProbe(() => call('GET', `/${id}`));
      expect(res.statusCode, res.body).toBe(200);
      expect((res.json() as Answer).data).not.toHaveProperty('extensions');
      expect(calls).toEqual([]);
    });

    it('answers the PATCH with the requested modules’ values too, so a slot save shows what it saved', async () => {
      calls.length = 0;
      const version = await versionOf(id);
      const res = await withProbe(() => call('PATCH', `/${id}?extensions=${PROBE}`, { version, description: 'With a description' }));
      expect(res.statusCode, res.body).toBe(200);
      const answered = res.json() as Answer;
      expect(answered.data.extensions).toEqual({ [PROBE]: { erpName: `ERP-${id.slice(0, 4)}` } });
      expect(calls).toEqual([[id]]);
    });

    it('refuses a malformed list on the PATCH before anything is written', async () => {
      const version = await versionOf(id);
      const res = await call('PATCH', `/${id}?extensions=Not-A-Module`, { version, description: 'Never written' });
      expect(res.statusCode, res.body).toBe(400);
      expect(await versionOf(id)).toBe(version);
    });

    it('refuses a malformed list on the read with 400', async () => {
      const res = await call('GET', `/${id}?extensions=Not-A-Module`);
      expect(res.statusCode, res.body).toBe(400);
    });

    it('still answers 404 for a product that does not exist, before any loader runs', async () => {
      calls.length = 0;
      const res = await withProbe(() => call('GET', `/00000000-0000-4000-8000-0000001930ff?extensions=${PROBE}`));
      expect(res.statusCode).toBe(404);
      expect(calls).toEqual([]);
    });
  });
});
