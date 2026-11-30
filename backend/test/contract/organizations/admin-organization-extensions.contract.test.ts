import { asValue } from 'awilix';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  EffectiveFormsResponseSchema,
  adminOrganizationDetailSchema,
  adminOrganizationListResponseSchema,
} from '@endora-commerce/contracts';
import {
  EntityExtensionLoaderRegistry,
  composeModules,
  createRootContainer,
} from '@endora-commerce/platform/composition';
import { createSchemaExtensionReads } from '@endora-commerce/platform/db';
import { EventBus } from '@endora-commerce/platform/events';
import { AuditLogEntry, SalesChannel } from '@endora-commerce/platform/kernel';
import type { SchemaExtensionReads } from '@endora-commerce/platform/kernel';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { CustomerAccount, Organization } from '../../helpers/package-entities.js';
import { registryCache } from '../../../src/kernel/lifecycle/registry-cache.js';
import { withModuleOff } from '../../helpers/off-state.js';

/**
 * `specs/193-admin-form-extensions/` WP-E1, T043 (FR-013, SC-001; OD-178-6) —
 * the organizations admin create and update bodies carry `extensions`, and the
 * route hands it to the Command unchanged, so a hook module on the action
 * receives its own slice inside the one transaction, and a key no present hook
 * module claims is refused before anything is written. T144 to T146 close the
 * rest of T043: the PATCH with a hook module that claims its key, the detail
 * and list reads serving `?extensions=` from an `adminReads` side-table loader
 * (#2035 item 1), and a field a deployment hides that the API still writes (I-9).
 *
 * The hook module is the `example` deployment's `command_hook_fixture`. It
 * hooks `organization.create`, acting on a marked name, and (T144)
 * `organization.admin_patch`, acting when it is handed a slice of its own. Its
 * "row" is the audit entry of its own Command, `command_hook_fixture.observe`,
 * which commits with the Organization or not at all; it notes a field, so the
 * core entry names it under `extensions`. Its manifest also hides
 * `orderConfirmationEmails` on `organization.edit` (T146).
 */

const FIXTURE = 'command_hook_fixture';
const SESSION = { b2b_session: 'stub-admin-session' };

describe('extensions on the organizations admin writes (193 T043)', () => {
  let h: BackendServerHandle;
  let channel: string;
  const stamp = Date.now().toString().slice(-8);
  let seq = 0;
  const taxId = (): string => `PL193E${stamp}${(seq++).toString().padStart(2, '0')}`;

  const createBody = (name: string, extra: Record<string, unknown> = {}): Record<string, unknown> => ({
    name,
    taxId: taxId(),
    registeredAddress: { street: 'ul. Formularzowa 1', city: 'Kraków', postalCode: '30-193', country: 'PL' },
    salesChannelIds: [channel],
    ...extra,
  });

  const create = (payload: Record<string, unknown>) =>
    h.app.inject({ method: 'POST', url: '/api/v1/admin/organizations', cookies: SESSION, payload });
  const patch = (id: string, payload: Record<string, unknown>) =>
    h.app.inject({ method: 'PATCH', url: `/api/v1/admin/organizations/${id}`, cookies: SESSION, payload });

  const organizationWithTaxId = (value: string) => h.em().fork().findOne(Organization, { taxId: value });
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
    const em = h.em();
    const sales = em.create(SalesChannel, {
      code: `forms-${stamp}`,
      name: { en: 'forms' },
      defaultLanguage: 'en',
      languages: ['en'],
      defaultCurrency: 'PLN',
      currencies: ['PLN'],
    });
    await em.persist(sales).flush();
    channel = sales.id;
  });

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  describe('POST /api/v1/admin/organizations', () => {
    it('writes the Organization and the hook module’s row atomically, with one core entry naming the hook’s fields', async () => {
      const payload = createBody(`CMDHOOK Form ${stamp}`, { extensions: { [FIXTURE]: { note: 'kept' } } });
      const res = await withFixture(true, () => create(payload));
      expect(res.statusCode, res.body).toBe(201);
      const org = await organizationWithTaxId(payload['taxId'] as string);
      expect(org).not.toBeNull();

      const entries = await entriesFor(org!.id);
      const core = entries.filter((entry) => entry.action === 'organization.create');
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
      const payload = createBody(`CMDHOOK Unclaimed ${stamp}`, { extensions: { nobody_here: { note: 'x' } } });
      const res = await withFixture(true, () => create(payload));
      expect(res.statusCode, res.body).toBe(422);
      expect(res.json()).toMatchObject({ error: { code: 'COMMAND_EXTENSION_UNCLAIMED' } });
      expect(await organizationWithTaxId(payload['taxId'] as string)).toBeNull();
    });

    it('refuses the hook module’s own key while it is switched off — it claims nothing then (XVII)', async () => {
      const payload = createBody(`CMDHOOK Off ${stamp}`, { extensions: { [FIXTURE]: { note: 'x' } } });
      const res = await withFixture(false, () => create(payload));
      expect(res.statusCode, res.body).toBe(422);
      expect(res.json()).toMatchObject({ error: { code: 'COMMAND_EXTENSION_UNCLAIMED' } });
      expect(await organizationWithTaxId(payload['taxId'] as string)).toBeNull();
    });

    it('answers an empty extensions object exactly as a body without it', async () => {
      const payload = createBody(`Plain ${stamp}`, { extensions: {} });
      const res = await withFixture(true, () => create(payload));
      expect(res.statusCode, res.body).toBe(201);
      const org = await organizationWithTaxId(payload['taxId'] as string);
      const core = (await entriesFor(org!.id)).find((entry) => entry.action === 'organization.create');
      expect(core?.stateAfter).not.toHaveProperty('extensions');
    });

    it('refuses a malformed extensions object at the boundary', async () => {
      const nine = Object.fromEntries(Array.from({ length: 9 }, (_, index) => [`acme_${index}`, {}]));
      for (const extensions of [nine, { 'Not-A-Module': {} }, ['acme_erp']]) {
        const payload = createBody(`Malformed ${stamp}`, { extensions });
        const res = await create(payload);
        expect(res.statusCode, JSON.stringify(extensions)).toBe(400);
        expect(await organizationWithTaxId(payload['taxId'] as string)).toBeNull();
      }
    });
  });

  describe('PATCH /api/v1/admin/organizations/:id (T144)', () => {
    let id: string;

    beforeAll(async () => {
      const payload = createBody(`Patched ${stamp}`);
      const res = await create(payload);
      expect(res.statusCode, res.body).toBe(201);
      id = (res.json() as { data: { id: string } }).data.id;
    });

    /** The entries written since `count` existed: every step here edits the one Organization. */
    const entriesSince = async (count: number) => (await entriesFor(id)).slice(count);
    const storedEmails = async () => (await h.em().fork().findOne(Organization, { id }))?.orderConfirmationEmails ?? [];

    it('writes the hook module’s row in the patch’s transaction, with one core entry naming the slot field', async () => {
      const before = (await entriesFor(id)).length;
      const res = await withFixture(true, () =>
        patch(id, { orderConfirmationEmails: ['ops@example.test'], extensions: { [FIXTURE]: { note: 'kept' } } }),
      );
      expect(res.statusCode, res.body).toBe(200);
      expect(await storedEmails()).toEqual(['ops@example.test']);

      const added = await entriesSince(before);
      // Two entries and no more: the edit's and the hook module's own.
      expect(added).toHaveLength(2);
      const core = added.filter((entry) => entry.action === 'organization.admin_patch');
      expect(core).toHaveLength(1);
      expect(core[0]!.stateAfter).toMatchObject({
        changedFields: ['orderConfirmationEmails'],
        extensions: { [FIXTURE]: { changedFields: ['x_command_hook_fixture_observed'] } },
      });
      const own = added.filter((entry) => entry.action === 'command_hook_fixture.observe');
      expect(own).toHaveLength(1);
      expect(own[0]!.requestId).toBeTruthy();
      expect(own[0]!.requestId).toBe(core[0]!.requestId);
      // The hook was handed the edit's names, as the core entry records them.
      expect(own[0]!.stateAfter).toMatchObject({ hookId: 'observe-admin-patch', changedFields: ['orderConfirmationEmails'] });
      // Names, never values: the slice's value is in no entry.
      expect(JSON.stringify(added.map((entry) => entry.stateAfter))).not.toContain('kept');
    });

    it('runs the edit for an extensions-only PATCH: the hook’s row commits and one core entry names the slot field', async () => {
      const before = (await entriesFor(id)).length;
      const res = await withFixture(true, () => patch(id, { extensions: { [FIXTURE]: { note: 'alone' } } }));
      expect(res.statusCode, res.body).toBe(200);
      expect(await storedEmails()).toEqual(['ops@example.test']);

      const added = await entriesSince(before);
      expect(added).toHaveLength(2);
      const core = added.filter((entry) => entry.action === 'organization.admin_patch');
      expect(core).toHaveLength(1);
      expect(core[0]!.stateAfter).toMatchObject({
        changedFields: [],
        extensions: { [FIXTURE]: { changedFields: ['x_command_hook_fixture_observed'] } },
      });
      const own = added.filter((entry) => entry.action === 'command_hook_fixture.observe');
      expect(own).toHaveLength(1);
      expect(own[0]!.requestId).toBe(core[0]!.requestId);
      // The edit named no core field, so the hook was handed none.
      expect(own[0]!.stateAfter).toMatchObject({ hookId: 'observe-admin-patch', changedFields: [] });
      expect(JSON.stringify(added.map((entry) => entry.stateAfter))).not.toContain('alone');
    });

    it('rolls the whole edit back when the hook module refuses it: no column, no entry', async () => {
      const before = (await entriesFor(id)).length;
      const res = await withFixture(true, () =>
        patch(id, { orderConfirmationEmails: ['vetoed@example.test'], extensions: { [FIXTURE]: { veto: true } } }),
      );
      expect(res.statusCode, res.body).toBe(409);
      expect(res.json()).toMatchObject({ error: { code: 'COMMAND_HOOK_FIXTURE_REFUSED' } });
      expect(await storedEmails()).toEqual(['ops@example.test']);
      expect(await entriesSince(before)).toEqual([]);
    });

    it('refuses a key no present hook module claims with 422 COMMAND_EXTENSION_UNCLAIMED, and nothing changes', async () => {
      const before = (await entriesFor(id)).length;
      const res = await withFixture(true, () =>
        patch(id, { orderConfirmationEmails: ['other@example.test'], extensions: { nobody_here: { note: 'x' } } }),
      );
      expect(res.statusCode, res.body).toBe(422);
      expect(res.json()).toMatchObject({ error: { code: 'COMMAND_EXTENSION_UNCLAIMED' } });
      expect(await storedEmails()).toEqual(['ops@example.test']);
      expect(await entriesSince(before)).toEqual([]);
    });

    it('refuses the hook module’s own key while it is switched off — it claims nothing then (XVII)', async () => {
      const before = (await entriesFor(id)).length;
      const res = await withFixture(false, () =>
        patch(id, { orderConfirmationEmails: ['off@example.test'], extensions: { [FIXTURE]: { note: 'x' } } }),
      );
      expect(res.statusCode, res.body).toBe(422);
      expect(res.json()).toMatchObject({ error: { code: 'COMMAND_EXTENSION_UNCLAIMED' } });
      expect(await storedEmails()).toEqual(['ops@example.test']);
      expect(await entriesSince(before)).toEqual([]);
    });

    it('writes as before with an empty extensions object: one entry, no extensions, the fixture not run', async () => {
      const before = (await entriesFor(id)).length;
      const res = await withFixture(true, () => patch(id, { orderConfirmationEmails: ['plain@example.test'], extensions: {} }));
      expect(res.statusCode, res.body).toBe(200);
      expect(await storedEmails()).toEqual(['plain@example.test']);
      const added = await entriesSince(before);
      expect(added.map((entry) => entry.action)).toEqual(['organization.admin_patch']);
      expect(added[0]!.stateAfter).toMatchObject({ changedFields: ['orderConfirmationEmails'] });
      expect(added[0]!.stateAfter).not.toHaveProperty('extensions');
    });
  });

  // T145 (#2035 item 1, FR-015, D-300.1, D-300.24) — the detail and list reads serve
  // `?extensions=<module>` from a side-table loader that opts into admin reads. The loader is
  // a probe module composed as a root composes one and read through the platform's own
  // `createSchemaExtensionReads`, swapped in for the kernel's for the call, as the projects and
  // crm precedents do: the composed registry is sealed, so a loader cannot join it after boot.
  describe('GET /api/v1/admin/organizations[/:id]?extensions= (T145)', () => {
    const PROBE = 'acme_probe';
    let withValue: string;
    let withoutValue: string;
    let present = true;
    const calls: string[][] = [];
    let probeReads: SchemaExtensionReads;
    const listQuery = (extra: string) => `?q=${encodeURIComponent(`Read ${stamp}`)}&pageSize=50${extra}`;
    const read = (id: string, query = '') =>
      h.app.inject({ method: 'GET', url: `/api/v1/admin/organizations/${id}${query}`, cookies: SESSION });
    const list = (query: string) => h.app.inject({ method: 'GET', url: `/api/v1/admin/organizations${query}`, cookies: SESSION });

    beforeAll(async () => {
      const ids: string[] = [];
      for (const label of ['with', 'without']) {
        const res = await create(createBody(`Read ${stamp} ${label}`));
        expect(res.statusCode, res.body).toBe(201);
        ids.push((res.json() as { data: { id: string } }).data.id);
      }
      [withValue, withoutValue] = ids as [string, string];

      const registry = new EntityExtensionLoaderRegistry({
        declarations: [{ moduleId: PROBE, entity: 'organizations.Organization', table: `${PROBE}_refs` }],
      });
      composeModules(
        [
          {
            id: PROBE,
            version: '1.0.0',
            registerModule: (ctx) =>
              ctx.entityExtensionLoaders([
                {
                  host: 'organizations.Organization',
                  schema: z.object({ erpCode: z.string() }),
                  adminReads: true,
                  // Only the first Organization has a side row: the second reads `null`.
                  load: async (ids) => {
                    calls.push([...ids]);
                    return new Map(ids.filter((candidate) => candidate === withValue).map((candidate) => [candidate, { erpCode: `ERP-${candidate.slice(0, 4)}` }]));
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

    it('serves the loader’s value on the detail, null for a record with no value, once per response', async () => {
      calls.length = 0;
      const res = await withProbe(() => read(withValue, `?extensions=${PROBE}`));
      expect(res.statusCode, res.body).toBe(200);
      const detail = adminOrganizationDetailSchema.parse(res.json().data);
      expect(detail.extensions).toEqual({ [PROBE]: { erpCode: `ERP-${withValue.slice(0, 4)}` } });
      expect(calls).toEqual([[withValue]]);

      const none = await withProbe(() => read(withoutValue, `?extensions=${PROBE}`));
      expect(none.statusCode, none.body).toBe(200);
      // `null` is on the wire, not an absent key (D-300.24).
      expect(none.json().data.extensions).toStrictEqual({ [PROBE]: null });
      expect(adminOrganizationDetailSchema.parse(none.json().data).extensions).toEqual({ [PROBE]: null });
    });

    it('serves the loader’s values on the list, one loader call for the page', async () => {
      calls.length = 0;
      const res = await withProbe(() => list(listQuery(`&extensions=${PROBE}`)));
      expect(res.statusCode, res.body).toBe(200);
      const { data } = adminOrganizationListResponseSchema.parse(res.json());
      const byId = new Map(data.map((record) => [record.id, record.extensions]));
      expect(byId.get(withValue)).toEqual({ [PROBE]: { erpCode: `ERP-${withValue.slice(0, 4)}` } });
      expect(byId.get(withoutValue)).toEqual({ [PROBE]: null });
      expect(calls).toHaveLength(1);
      expect([...calls[0]!].sort()).toEqual([withValue, withoutValue].sort());
    });

    it('leaves the key absent for a module that was not requested, that is off, or that serves nothing here', async () => {
      // Requested alone, the probe's key is the only one: the deployment's own side-table
      // module (`example_erp_keys`, a loader without `adminReads`) is not served unasked.
      const asked = await withProbe(() => read(withValue, `?extensions=${PROBE}`));
      expect(Object.keys(asked.json().data.extensions)).toEqual([PROBE]);
      const other = await withProbe(() => read(withValue, '?extensions=nobody_here'));
      expect(other.json().data.extensions).toEqual({});
      const listed = await withProbe(() => list(listQuery('&extensions=nobody_here')));
      for (const record of listed.json().data as Array<{ extensions: unknown }>) expect(record.extensions).toEqual({});

      present = false;
      try {
        calls.length = 0;
        const off = await withProbe(() => read(withValue, `?extensions=${PROBE}`));
        expect(off.statusCode, off.body).toBe(200);
        expect(off.json().data.extensions).toEqual({});
        const offList = await withProbe(() => list(listQuery(`&extensions=${PROBE}`)));
        for (const record of offList.json().data as Array<{ extensions: unknown }>) expect(record.extensions).toEqual({});
        // Off behaves as never installed: its loader is not even called (XVII).
        expect(calls).toEqual([]);
      } finally {
        present = true;
      }
    });

    it('answers exactly as before without the parameter: no extensions key, no loader call', async () => {
      calls.length = 0;
      const res = await withProbe(() => read(withValue));
      expect(res.statusCode, res.body).toBe(200);
      expect(res.json().data).not.toHaveProperty('extensions');
      const listed = await withProbe(() => list(listQuery('')));
      for (const record of listed.json().data as Array<Record<string, unknown>>) expect(record).not.toHaveProperty('extensions');
      expect(calls).toEqual([]);
    });
  });

  // T146 (I-9, FR-062) — `hidden` changes no API behaviour. The fixture's manifest hides
  // `orderConfirmationEmails` on `organization.edit`; the effective form serves it hidden, and the
  // admin PATCH still writes it.
  describe('a field a deployment hides on organization.edit (T146)', () => {
    let id: string;

    beforeAll(async () => {
      const res = await create(createBody(`Hidden ${stamp}`));
      expect(res.statusCode, res.body).toBe(201);
      id = (res.json() as { data: { id: string } }).data.id;
    });

    it('is served hidden by the effective forms, overridden by the deployment’s module', async () => {
      // `example` composes a second module that overrides these two fields,
      // `form_extension_fixture` (193 WP-G), and the harness starts every module
      // activated; off, the override list is this fixture's alone.
      const res = await withModuleOff('form_extension_fixture', 'deactivated', () =>
        h.app.inject({ method: 'GET', url: '/api/v1/admin/effective-forms', cookies: SESSION }),
      );
      expect(res.statusCode, res.body).toBe(200);
      const edit = EffectiveFormsResponseSchema.parse(res.json()).forms.find((form) => form.id === 'organization.edit');
      expect(edit, 'organization.edit is served').toBeDefined();
      const field = edit!.fields.find((candidate) => candidate.key === 'orderConfirmationEmails');
      expect(field).toMatchObject({
        hidden: true,
        overriddenBy: [{ module: FIXTURE, origin: 'deployment', kinds: ['hidden'] }],
      });
      // Narrowed to the edit form: the other field of the form is untouched.
      expect(edit!.fields.find((candidate) => candidate.key === 'fulfilmentStrategy')).toMatchObject({ hidden: false });
    });

    it('is still written by PATCH /api/v1/admin/organizations/:id, with the one entry naming it', async () => {
      const res = await patch(id, { orderConfirmationEmails: ['hidden@example.test'] });
      expect(res.statusCode, res.body).toBe(200);
      expect(res.json().data.orderConfirmationEmails).toEqual(['hidden@example.test']);
      const org = await h.em().fork().findOne(Organization, { id });
      expect(org?.orderConfirmationEmails).toEqual(['hidden@example.test']);
      const patches = (await entriesFor(id)).filter((entry) => entry.action === 'organization.admin_patch');
      expect(patches).toHaveLength(1);
      expect(patches[0]!.stateAfter).toMatchObject({ changedFields: ['orderConfirmationEmails'] });
    });
  });

  // `specs/193-admin-form-extensions/` T139 (FR-013 as amended, D-300.57) — the member create
  // runs `customer_account.create`, a writer of the `customer_account` field set, so its body
  // carries `extensions` too. The fixture hooks `customer_account.create` and notes a field on an
  // account whose first name carries its marker, only when the write handed it its slice.
  describe('POST /api/v1/admin/organizations/:id/members', () => {
    let id: string;
    const email = (label: string): string => `t139-${label}-${stamp}@example.test`;
    const member = (label: string, extra: Record<string, unknown> = {}): Record<string, unknown> => ({
      email: email(label),
      firstName: 'CMDHOOK Ada',
      lastName: 'Lovelace',
      password: 'a-very-strong-pass',
      ...extra,
    });
    const addMember = (payload: Record<string, unknown>) =>
      h.app.inject({ method: 'POST', url: `/api/v1/admin/organizations/${id}/members`, cookies: SESSION, payload });
    const accountWithEmail = (value: string) => h.em().fork().findOne(CustomerAccount, { email: value });

    beforeAll(async () => {
      const res = await create(createBody(`Members ${stamp}`));
      expect(res.statusCode, res.body).toBe(201);
      id = (res.json() as { data: { id: string } }).data.id;
    });

    it('hands the hook module its slot slice: the account’s one entry names the hook’s fields', async () => {
      const res = await withFixture(true, () => addMember(member('slot', { extensions: { [FIXTURE]: { note: 'kept' } } })));
      expect(res.statusCode, res.body).toBe(201);
      const account = await accountWithEmail(email('slot'));
      expect(account).not.toBeNull();
      const core = (await entriesFor(account!.id)).filter((entry) => entry.action === 'customer_account.create');
      expect(core).toHaveLength(1);
      expect(core[0]!.stateAfter).toMatchObject({
        extensions: { [FIXTURE]: { changedFields: ['x_command_hook_fixture_account_observed'] } },
      });
      expect(JSON.stringify(core[0]!.stateAfter)).not.toContain('kept');
    });

    it('refuses a key no present hook module claims with 422 COMMAND_EXTENSION_UNCLAIMED, creating nobody', async () => {
      const res = await withFixture(true, () => addMember(member('unclaimed', { extensions: { nobody_here: { note: 'x' } } })));
      expect(res.statusCode, res.body).toBe(422);
      expect(res.json()).toMatchObject({ error: { code: 'COMMAND_EXTENSION_UNCLAIMED' } });
      expect(await accountWithEmail(email('unclaimed'))).toBeNull();
    });

    it('creates the member as before when the body carries no extensions', async () => {
      const res = await withFixture(true, () => addMember(member('plain')));
      expect(res.statusCode, res.body).toBe(201);
      const account = await accountWithEmail(email('plain'));
      const core = (await entriesFor(account!.id)).find((entry) => entry.action === 'customer_account.create');
      expect(core).toBeDefined();
      expect(core?.stateAfter).not.toHaveProperty('extensions');
    });
  });
});
