import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AuditLogEntry } from '@endora-commerce/platform/kernel';

import {
  FORM_EXTENSION_FIXTURE_NAME_MAX,
  FORM_EXTENSION_FIXTURE_PROFILES_ROUTE,
  FORM_EXTENSION_FIXTURE_TABLE,
} from '../../../src/apps/example/modules/form_extension_fixture/manifest.js';
import { expectModuleAbsent, withModuleOff } from '../../helpers/off-state.js';
import type { BackendServerHandle } from '../../helpers/test-server.js';
import {
  ADMIN,
  bootOnDeploymentDatabase,
  createSalesChannel,
  effectiveForms,
  setActive,
  taxIdFactory,
  type FixtureServer,
} from './form-extension-fixture-harness.js';

/**
 * The off-state proof of `form_extension_fixture` (`specs/193-admin-form-extensions/`
 * T073, US1 scenario 4, SC-004; Constitution XVII item 6;
 * `specs/conventions/module-activation.md`). The template is
 * `overlay-notes-fixture-off-state.test.ts`: the fixture owns a table, so the
 * server runs on the `example` deployment's own database.
 *
 * Item 6, surface by surface:
 *
 *  - **API** — its one route answers `MODULE_DISABLED` on both axes and answers
 *    again after (`expectModuleAbsent`); the slot's key on a write is refused as
 *    unclaimed, and `?extensions=` no longer serves it;
 *  - **admin** — the presence projection reports it absent, and the effective
 *    forms carry none of its overrides, so the forms show no field of it (its
 *    slots are filtered by that presence in the kit);
 *  - **behaviour** — its rules stop binding: a name its rule refuses is written;
 *  - **byte-identical** — an Organization's create and edit answer, and audit,
 *    exactly as they do with the module not offered at all (the platform axis,
 *    which is how bare core sees it): every id, tax ID, path and timestamp
 *    normalised, nothing else;
 *  - **configuration** — its only setting is its activation control;
 *  - **permissions** — it declares none;
 *  - **storefront** — it contributes none;
 *  - **rows** — off is not uninstall: the slot value written before the flip is
 *    served again once it is back on, and its rules bind again.
 */

// A file-local literal: `check:off-state-coverage` reads the subject of each
// `expectModuleAbsent` / `withModuleOff` call off the source.
const FIXTURE = 'form_extension_fixture';
const LONG_NAME = `Off-state ${'X'.repeat(FORM_EXTENSION_FIXTURE_NAME_MAX)}`;

let server: FixtureServer;
let h: BackendServerHandle;
let channel: string;
let kept: string;
const taxId = taxIdFactory('PL193O');

const address = { street: 'ul. Wyłączona 1', city: 'Gdańsk', postalCode: '80-193', country: 'PL' };
const createBody = (name: string, extra: Record<string, unknown> = {}) => ({
  name,
  taxId: taxId(),
  registeredAddress: address,
  salesChannelIds: [channel],
  ...extra,
});

const create = (payload: Record<string, unknown>) =>
  h.app.inject({ method: 'POST', url: '/api/v1/admin/organizations', cookies: ADMIN, payload });
const patch = (id: string, payload: Record<string, unknown>) =>
  h.app.inject({ method: 'PATCH', url: `/api/v1/admin/organizations/${id}`, cookies: ADMIN, payload });
const detail = (id: string) =>
  h.app.inject({ method: 'GET', url: `/api/v1/admin/organizations/${id}?extensions=${FIXTURE}`, cookies: ADMIN });

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gu;
const TIMESTAMP = /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})/gu;

/** The bytes, with what the database chooses per row — ids, timestamps — and the run's own tax IDs replaced. */
function normalised(value: unknown, taxIds: readonly string[]): string {
  let text = JSON.stringify(value);
  for (const [index, id] of taxIds.entries()) text = text.split(id).join(`<taxId${index}>`);
  return text.replace(UUID, '<uuid>').replace(TIMESTAMP, '<timestamp>');
}

/**
 * One Organization written the way an operator writes one — the create, then an
 * edit of its name and its order-confirmation e-mails — answered and audited.
 */
async function writeOnce(name: string): Promise<string> {
  const body = createBody(name);
  const created = await create(body);
  expect(created.statusCode, created.body).toBe(201);
  const id = (created.json() as { data: { id: string } }).data.id;
  const edited = await patch(id, { name: `${name} (edited)`, orderConfirmationEmails: ['orders@example.test'] });
  expect(edited.statusCode, edited.body).toBe(200);
  const entries = await h.em().fork().find(AuditLogEntry, { objectId: id }, { orderBy: { actedAt: 'asc' } });
  const audit = entries.map((entry) => ({
    action: entry.action,
    objectType: entry.objectType,
    actorAdminUserId: entry.actorAdminUserId ?? null,
    actorCustomerAccountId: entry.actorCustomerAccountId ?? null,
    stateBefore: entry.stateBefore ?? null,
    stateAfter: entry.stateAfter ?? null,
  }));
  return normalised({ created: created.json(), edited: edited.json(), audit }, [body.taxId]);
}

beforeAll(async () => {
  server = await bootOnDeploymentDatabase();
  h = server.h;
  channel = await createSalesChannel(h, `fef-off-${Date.now().toString().slice(-8)}`);
  await setActive(h, FIXTURE, true);
}, 180_000);

afterAll(async () => {
  await server?.close();
});

describe('form_extension_fixture while it is off (193 T073) [integration]', () => {
  it('writes its slot value with the Organization while on: its own row, one core entry naming the field', async () => {
    const created = await create(createBody('Off-state kept', { extensions: { [FIXTURE]: { customerNumber: 'C-1001' } } }));
    expect(created.statusCode, created.body).toBe(201);
    kept = (created.json() as { data: { id: string } }).data.id;

    const rows = await h
      .em()
      .fork()
      .getConnection()
      .execute<Array<{ customer_number: string }>>(`select "customer_number" from "${FORM_EXTENSION_FIXTURE_TABLE}" where "organization_id" = ?`, [kept]);
    expect(rows.map((row) => row.customer_number)).toEqual(['C-1001']);
    const core = await h.em().fork().find(AuditLogEntry, { objectId: kept, action: 'organization.create' });
    expect(core).toHaveLength(1);
    expect(core[0]!.stateAfter).toMatchObject({ extensions: { [FIXTURE]: { changedFields: ['customerNumber'] } } });
    // Names, never values.
    expect(JSON.stringify(core[0]!.stateAfter)).not.toContain('C-1001');

    const read = await detail(kept);
    expect(read.statusCode, read.body).toBe(200);
    expect(read.json().data.extensions).toEqual({ [FIXTURE]: { customerNumber: 'C-1001', dispatchPolicy: null } });
  });

  it('is absent from every surface while off, on both axes, and restored after', async () => {
    await expectModuleAbsent(h, FIXTURE, {
      routes: [{ url: FORM_EXTENSION_FIXTURE_PROFILES_ROUTE, cookies: ADMIN }],
      adminPresence: { cookies: ADMIN },
    });
  });

  // `withModuleOff` restores by re-seeding the registry cache, which leaves every
  // module activated in memory; each case therefore switches the fixture off
  // through the operator's endpoint, which re-reads what is stored.
  describe('switched off', () => {
    beforeEach(async () => {
      await setActive(h, FIXTURE, false);
    });

    afterAll(async () => {
      await setActive(h, FIXTURE, true);
    });

    it('answers and audits an Organization’s create and edit byte for byte as when the module is not offered', async () => {
      const notOffered = await withModuleOff(FIXTURE, 'platform-unavailable', () => writeOnce(LONG_NAME));
      await setActive(h, FIXTURE, false);
      const off = await writeOnce(LONG_NAME);
      expect(off).toBe(notOffered);
      // …and no entry names the module.
      expect(off).not.toContain(FIXTURE);
    });

    it('serves effective forms carrying none of its overrides, identical to the module not offered', async () => {
      const notOffered = await withModuleOff(FIXTURE, 'platform-unavailable', () => effectiveForms(h));
      await setActive(h, FIXTURE, false);
      const off = await effectiveForms(h);
      expect(JSON.stringify(off)).toBe(JSON.stringify(notOffered));
      expect(JSON.stringify(off)).not.toContain(FIXTURE);
    });

    it('no longer serves its slot value, and refuses its key on a write as unclaimed, writing nothing', async () => {
      const read = await detail(kept);
      expect(read.statusCode, read.body).toBe(200);
      expect(read.json().data.extensions).toEqual({});

      const body = createBody('Off-state slot', { extensions: { [FIXTURE]: { customerNumber: 'C-2002' } } });
      const res = await create(body);
      expect(res.statusCode, res.body).toBe(422);
      expect(res.json().error.code).toBe('COMMAND_EXTENSION_UNCLAIMED');
      const rows = await h.em().fork().getConnection().execute<unknown[]>(`select 1 from "${FORM_EXTENSION_FIXTURE_TABLE}" where "customer_number" = 'C-2002'`);
      expect(rows).toEqual([]);
    });
  });

  describe('switched back on', () => {
    it('serves the value it kept while off', async () => {
      const read = await detail(kept);
      expect(read.statusCode, read.body).toBe(200);
      expect(read.json().data.extensions).toEqual({ [FIXTURE]: { customerNumber: 'C-1001', dispatchPolicy: null } });
    });

    it('binds its rules and serves its overrides again', async () => {
      const res = await create(createBody(LONG_NAME));
      expect(res.statusCode, res.body).toBe(422);
      expect(res.json().error.code).toBe('FIELD_RULE_VIOLATION');
      const forms = await effectiveForms(h);
      const taxIdField = forms.forms.find((form) => form.id === 'organization.create')?.fields.find((field) => field.key === 'taxId');
      expect(taxIdField?.label).toEqual({ source: 'code', module: FIXTURE, key: 'forms.taxId.label' });
    });

    it('writes its slot value again', async () => {
      const res = await patch(kept, { extensions: { [FIXTURE]: { customerNumber: 'C-1002' } } });
      expect(res.statusCode, res.body).toBe(200);
      const read = await detail(kept);
      expect(read.json().data.extensions).toEqual({ [FIXTURE]: { customerNumber: 'C-1002', dispatchPolicy: null } });
    });
  });
});
