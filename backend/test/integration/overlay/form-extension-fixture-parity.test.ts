import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  ORGANIZATION_FIELD_SET,
  type EffectiveFormsResponse,
  type OrganizationCommandPort,
  type OrganizationRecord,
} from '@endora-commerce/contracts';
import { AuditLogEntry } from '@endora-commerce/platform/kernel';
import { withSystemScope } from '@endora-commerce/platform/tenancy';

// The admin form's own client check, by its file: `@endora-commerce/admin-kit/lib`
// is a React barrel, and this one file imports only the contracts.
import { clientFieldViolations } from '../../../../packages/admin-kit/src/lib/forms/rules.js';
import { FORM_EXTENSION_FIXTURE_NAME_MAX } from '../../../src/apps/example/modules/form_extension_fixture/manifest.js';
import { Organization } from '../../helpers/package-entities.js';
import { TEST_ADMIN_ID } from '../../helpers/test-actors.js';
import type { BackendServerHandle } from '../../helpers/test-server.js';
import { runWithTenantContext, type TenantContext } from '../../../src/tenancy/tenant-context.js';
import {
  ADMIN,
  FIXTURE,
  bootOnDeploymentDatabase,
  createSalesChannel,
  effectiveForm,
  effectiveForms,
  refusalOf,
  setActive,
  taxIdFactory,
  type FixtureServer,
} from './form-extension-fixture-harness.js';

/**
 * `specs/193-admin-form-extensions/` T072, SC-002 — the 4-path parity of every
 * rule `form_extension_fixture` tightens on the organization field set: the
 * same input is refused with the same `details[].code`, at the same path,
 * through
 *
 *  1. **the form** — the admin kit's own client check, `clientFieldViolations`,
 *     fed the effective form the server serves, exactly as `DeclaredForm` feeds it;
 *  2. **the admin API** — the route the form submits to;
 *  3. **an import row** — `organizationCommandPort` called by a worker with no
 *     administrator (`withSystemScope`), naming itself through `source`. Core
 *     ships no organization import adapter, so an ERP customer-master import is
 *     this shape: a system actor on the owner's port
 *     (`specs/186-aggregate-ports/` US1a);
 *  4. **a port call** — the same port under an administrator's ambient context.
 *
 * And nothing is written on any path that refuses. The rules:
 *
 *  - `organization.name` — `maxLength` tightened to the ERP's 80 characters
 *    (`too_long`), held on the create and on every edit that changes the name;
 *  - `organization.orderConfirmationEmails` — `requiredWhen` the Organization is
 *    VAT-exempt (`required`), held when an edit clears the list.
 *
 * **What is not here.** The task names one rule on `product.update` and one on
 * `product.scoped_values.save`. No product field invites a server-enforced kind
 * until WP-P2 / WP-P3 widen `name`, `description`, `urlKey` and `status`
 * (D-300.35; `product-form.ts`'s `FIELD_ACCEPTS`), and composition refuses a
 * `validation` override on any of them today (`override-not-accepted`), so the
 * fixture cannot declare one. Those two parity cases land with the widening.
 */

const LONG_NAME = `Hurtownia Materiałów Budowlanych i Wykończeniowych ${'Ż'.repeat(FORM_EXTENSION_FIXTURE_NAME_MAX)}`;
const SOURCE = 'erp.customer-master';

let server: FixtureServer;
let h: BackendServerHandle;
let port: OrganizationCommandPort;
let channel: string;
const taxId = taxIdFactory('PL193G');
const admin: TenantContext = { mode: 'all', actor: { kind: 'admin', id: TEST_ADMIN_ID } };
const asAdmin = <T>(fn: () => Promise<T>): Promise<T> => runWithTenantContext(admin, fn);
const asImport = <T>(fn: () => Promise<T>): Promise<T> => withSystemScope('test: ERP customer-master import row', fn);

const address = { street: 'ul. Formularzowa 1', city: 'Kraków', postalCode: '30-193', country: 'PL' };

function createBody(name: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return { name, taxId: taxId(), registeredAddress: address, salesChannelIds: [channel], ...extra };
}

function portInput(name: string, extra: Record<string, unknown> = {}) {
  return {
    name,
    taxId: taxId(),
    registeredAddress: address,
    salesChannelIds: [channel] as [string],
    status: 'active' as const,
    ...extra,
  };
}

const stored = (id: string) => h.em().fork().findOneOrFail(Organization, { id });
const byTaxId = (value: string) => h.em().fork().findOne(Organization, { taxId: value });
const entryCount = (objectId: string) => h.em().fork().count(AuditLogEntry, { objectId });

interface Detail {
  readonly path: string;
  readonly code: string;
}
const codesOf = (details: unknown): Detail[] =>
  (Array.isArray(details) ? (details as Detail[]) : []).map(({ path, code }) => ({ path, code }));

/** The form's own verdict: the client check over the effective form, as `DeclaredForm` runs it. */
function formVerdict(
  forms: EffectiveFormsResponse,
  formId: string,
  input: { mode: 'create' | 'edit'; values: Record<string, unknown>; initialValues?: Record<string, unknown> },
): Detail[] {
  const form = effectiveForm(forms, formId);
  // The keys the form renders and submits: shown, not hidden, not read-only.
  const keys = form.fields.filter((field) => !field.hidden && !field.readOnly).map((field) => field.key);
  return clientFieldViolations({
    mode: input.mode,
    fieldSet: ORGANIZATION_FIELD_SET,
    fields: form.fields,
    keys,
    values: input.values,
    ...(input.initialValues === undefined ? {} : { initialValues: input.initialValues }),
  }).map(({ path, code }) => ({ path, code }));
}

beforeAll(async () => {
  server = await bootOnDeploymentDatabase();
  h = server.h;
  port = h.container.resolve<OrganizationCommandPort>('organizationCommandPort');
  channel = await createSalesChannel(h, `fef-parity-${Date.now().toString().slice(-8)}`);
  await setActive(h, FIXTURE, true);
}, 180_000);

afterAll(async () => {
  await server?.close();
});

describe('form_extension_fixture — 4-path parity on organization (193 T072, SC-002) [integration]', () => {
  describe(`organization.name: maxLength ${FORM_EXTENSION_FIXTURE_NAME_MAX} (too_long)`, () => {
    const expected: Detail[] = [{ path: 'name', code: 'too_long' }];

    it('serves the tightening on the create form', async () => {
      const field = effectiveForm(await effectiveForms(h), 'organization.create').fields.find((candidate) => candidate.key === 'name');
      expect(field?.validation).toMatchObject({ maxLength: FORM_EXTENSION_FIXTURE_NAME_MAX });
      expect(field?.overriddenBy).toContainEqual(expect.objectContaining({ module: FIXTURE, origin: 'deployment', kinds: ['validation'] }));
    });

    it('1. the form refuses it before it submits', async () => {
      const values = { name: LONG_NAME, taxId: 'PL5260001246', registeredAddress: address, status: 'active', salesChannelIds: [channel] };
      expect(formVerdict(await effectiveForms(h), 'organization.create', { mode: 'create', values })).toEqual(expected);
    });

    it('2. the admin API refuses the create and the edit, writing nothing', async () => {
      const body = createBody(LONG_NAME);
      const created = await h.app.inject({ method: 'POST', url: '/api/v1/admin/organizations', cookies: ADMIN, payload: body });
      expect(created.statusCode, created.body).toBe(422);
      expect(created.json().error.code).toBe('FIELD_RULE_VIOLATION');
      expect(codesOf(created.json().error.details)).toEqual(expected);
      expect(await byTaxId(body['taxId'] as string)).toBeNull();

      const ok = await h.app.inject({ method: 'POST', url: '/api/v1/admin/organizations', cookies: ADMIN, payload: createBody('Parity edit target') });
      expect(ok.statusCode, ok.body).toBe(201);
      const id = (ok.json() as { data: { id: string } }).data.id;
      const entries = await entryCount(id);
      const edited = await h.app.inject({ method: 'PATCH', url: `/api/v1/admin/organizations/${id}`, cookies: ADMIN, payload: { name: LONG_NAME } });
      expect(edited.statusCode, edited.body).toBe(422);
      expect(codesOf(edited.json().error.details)).toEqual(expected);
      expect((await stored(id)).name).toBe('Parity edit target');
      expect(await entryCount(id)).toBe(entries);
    });

    it('3. an import row is refused, writing nothing', async () => {
      const input = portInput(LONG_NAME);
      const refused = await refusalOf(asImport(() => port.create(input, { source: SOURCE })));
      expect(refused).toMatchObject({ statusCode: 422, code: 'FIELD_RULE_VIOLATION' });
      expect(codesOf(refused.details)).toEqual(expected);
      expect(await byTaxId(input.taxId)).toBeNull();
    });

    it('4. a port call is refused, writing nothing', async () => {
      const created: OrganizationRecord = await asAdmin(() => port.create(portInput('Parity port target')));
      const entries = await entryCount(created.id);
      const refused = await refusalOf(asAdmin(() => port.update(created.id, { name: LONG_NAME })));
      expect(refused).toMatchObject({ statusCode: 422, code: 'FIELD_RULE_VIOLATION' });
      expect(codesOf(refused.details)).toEqual(expected);
      expect((await stored(created.id)).name).toBe('Parity port target');
      expect(await entryCount(created.id)).toBe(entries);
    });

    it('admits a name within the bound on every path', async () => {
      const name = 'N'.repeat(FORM_EXTENSION_FIXTURE_NAME_MAX);
      const values = { name, taxId: 'PL5260001246', registeredAddress: address, status: 'active', salesChannelIds: [channel] };
      expect(formVerdict(await effectiveForms(h), 'organization.create', { mode: 'create', values })).toEqual([]);
      const created = await h.app.inject({ method: 'POST', url: '/api/v1/admin/organizations', cookies: ADMIN, payload: createBody(name) });
      expect(created.statusCode, created.body).toBe(201);
      await asImport(() => port.create(portInput(name), { source: SOURCE }));
    });
  });

  describe('organization.orderConfirmationEmails: requiredWhen vatStatus = vat_exempt (required)', () => {
    const expected: Detail[] = [{ path: 'orderConfirmationEmails', code: 'required' }];
    let id: string;
    let loaded: Record<string, unknown>;

    beforeAll(async () => {
      const res = await h.app.inject({
        method: 'POST',
        url: '/api/v1/admin/organizations',
        cookies: ADMIN,
        payload: createBody('Parity VAT-exempt', { vatStatus: 'vat_exempt' }),
      });
      expect(res.statusCode, res.body).toBe(201);
      id = (res.json() as { data: { id: string } }).data.id;
      const seeded = await h.app.inject({
        method: 'PATCH',
        url: `/api/v1/admin/organizations/${id}`,
        cookies: ADMIN,
        payload: { orderConfirmationEmails: ['orders@example.test'] },
      });
      expect(seeded.statusCode, seeded.body).toBe(200);
      const row = await stored(id);
      loaded = {
        name: row.name,
        vatStatus: row.vatStatus,
        orderConfirmationEmails: row.orderConfirmationEmails,
        fulfilmentStrategy: row.fulfilmentStrategy,
      };
    });

    it('1. the form refuses clearing the list before it submits', async () => {
      // `command_hook_fixture` hides this field on `organization.edit`; the form
      // renders it — and so checks it — only while that fixture is off. Switched
      // through the operator's endpoint, so no other module's presence moves.
      await setActive(h, 'command_hook_fixture', false);
      try {
        const forms = await effectiveForms(h);
        expect(formVerdict(forms, 'organization.edit', { mode: 'edit', values: { ...loaded, orderConfirmationEmails: [] }, initialValues: loaded })).toEqual(expected);
        // An edit that leaves the list alone is not held (D-300.11).
        expect(formVerdict(forms, 'organization.edit', { mode: 'edit', values: loaded, initialValues: loaded })).toEqual([]);
      } finally {
        await setActive(h, 'command_hook_fixture', true);
      }
    });

    it('2. the admin API refuses it, writing nothing', async () => {
      const entries = await entryCount(id);
      const res = await h.app.inject({
        method: 'PATCH',
        url: `/api/v1/admin/organizations/${id}`,
        cookies: ADMIN,
        payload: { orderConfirmationEmails: [] },
      });
      expect(res.statusCode, res.body).toBe(422);
      expect(res.json().error.code).toBe('FIELD_RULE_VIOLATION');
      expect(codesOf(res.json().error.details)).toEqual(expected);
      expect((await stored(id)).orderConfirmationEmails).toEqual(['orders@example.test']);
      expect(await entryCount(id)).toBe(entries);
    });

    it('3. an import row is refused, writing nothing', async () => {
      const entries = await entryCount(id);
      const refused = await refusalOf(asImport(() => port.update(id, { orderConfirmationEmails: [] }, { source: SOURCE })));
      expect(refused).toMatchObject({ statusCode: 422, code: 'FIELD_RULE_VIOLATION' });
      expect(codesOf(refused.details)).toEqual(expected);
      expect((await stored(id)).orderConfirmationEmails).toEqual(['orders@example.test']);
      expect(await entryCount(id)).toBe(entries);
    });

    it('4. a port call is refused, writing nothing', async () => {
      const entries = await entryCount(id);
      const refused = await refusalOf(asAdmin(() => port.update(id, { orderConfirmationEmails: [] })));
      expect(refused).toMatchObject({ statusCode: 422, code: 'FIELD_RULE_VIOLATION' });
      expect(codesOf(refused.details)).toEqual(expected);
      expect((await stored(id)).orderConfirmationEmails).toEqual(['orders@example.test']);
      expect(await entryCount(id)).toBe(entries);
    });

    it('holds nothing on an edit that leaves the list alone', async () => {
      const res = await h.app.inject({ method: 'PATCH', url: `/api/v1/admin/organizations/${id}`, cookies: ADMIN, payload: { name: 'Parity VAT-exempt renamed' } });
      expect(res.statusCode, res.body).toBe(200);
    });
  });

  it('holds neither rule while the fixture is off', async () => {
    await setActive(h, FIXTURE, false);
    try {
      const res = await h.app.inject({ method: 'POST', url: '/api/v1/admin/organizations', cookies: ADMIN, payload: createBody(LONG_NAME) });
      expect(res.statusCode, res.body).toBe(201);
    } finally {
      await setActive(h, FIXTURE, true);
    }
  });
});
