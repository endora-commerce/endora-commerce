import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AuditLogEntry, hashPassword } from '@endora-commerce/platform/kernel';

import { FORM_EXTENSION_FIXTURE_IDENTITY_PERMISSION } from '../../../src/apps/example/modules/form_extension_fixture/manifest.js';
import { FormExtensionFixtureProfile } from '../../../src/apps/example/modules/form_extension_fixture/entities/form-extension-fixture-profile.entity.js';
import { AdminUser, Organization } from '../../helpers/package-entities.js';
import { ADMIN_COOKIES } from '../../helpers/test-actors.js';
import { STUB_CUSTOMER_PASSWORD } from '../../helpers/seed-organizations.js';
import type { BackendServerHandle } from '../../helpers/test-server.js';
import {
  ADMIN,
  FIXTURE,
  bootOnDeploymentDatabase,
  createSalesChannel,
  setActive,
  taxIdFactory,
  type FixtureServer,
} from '../../integration/overlay/form-extension-fixture-harness.js';

/**
 * Issue #2103 (`specs/193-admin-form-extensions/` FR-061) — a `writePermission`
 * is asked of the composed `admin_roles` over HTTP, so an administrator whose
 * role **holds** the code writes the guarded field, and one whose role lacks it
 * is refused `403 FIELD_WRITE_FORBIDDEN` with nothing written.
 *
 * Both guards are the `example` deployment's `form_extension_fixture`'s:
 *
 *  - a field-set override — `organization.vatStatus` carries
 *    `writePermission: organizations:change-tax-id`, held by the organizations
 *    field set's own check on `organization.admin_patch`;
 *  - a slot — its `fieldSlotHook` guards `customerNumber` with the same code,
 *    asked after its write on the host Command's transaction.
 *
 * Until the fix the platform asked through the request's platform scope, which
 * the composition roots leave empty: every administrator was refused, holders
 * included, so only the refusal below passed — for the wrong reason.
 *
 * The fixture owns a side table, so the server runs on the deployment's own
 * database, as the fixture's integration files do.
 */

const HOLDER = '00000000-0000-4000-8000-000000210301';
const NON_HOLDER = '00000000-0000-4000-8000-000000210302';
const HOLDER_SESSION = { b2b_session: 'stub-2103-holder-session' };
const NON_HOLDER_SESSION = { b2b_session: 'stub-2103-non-holder-session' };
const PATH = (id: string): string => `/api/v1/admin/organizations/${id}`;

let server: FixtureServer;
let h: BackendServerHandle;
let channel: string;
const stamp = Date.now().toString().slice(-8);
const taxId = taxIdFactory('PL2103');

async function createOrganization(name: string): Promise<string> {
  const res = await h.app.inject({
    method: 'POST',
    url: '/api/v1/admin/organizations',
    cookies: ADMIN,
    payload: {
      name,
      taxId: taxId(),
      registeredAddress: { street: 'ul. Uprawnień 1', city: 'Kraków', postalCode: '30-210', country: 'PL' },
      salesChannelIds: [channel],
    },
  });
  expect(res.statusCode, res.body).toBe(201);
  return (res.json() as { data: { id: string } }).data.id;
}

const patchAs = (cookies: Record<string, string>, id: string, payload: Record<string, unknown>) =>
  h.app.inject({ method: 'PATCH', url: PATH(id), cookies, payload });
const stored = (id: string) => h.em().fork().findOneOrFail(Organization, { id });
const profileOf = (id: string) => h.em().fork().findOne(FormExtensionFixtureProfile, { organizationId: id });
const patchEntries = (id: string) => h.em().fork().count(AuditLogEntry, { objectId: id, action: 'organization.admin_patch' });

beforeAll(async () => {
  server = await bootOnDeploymentDatabase();
  h = server.h;
  channel = await createSalesChannel(h, `fef-2103-${stamp}`);
  await setActive(h, FIXTURE, true);

  // Two administrators who may both edit organizations; only one holds the guard's code.
  const em = h.em().fork();
  for (const [code, id, permissions] of [
    ['org_identity_editor_2103', HOLDER, ['customers:read', 'customers:manage', FORM_EXTENSION_FIXTURE_IDENTITY_PERMISSION]],
    ['org_editor_2103', NON_HOLDER, ['customers:read', 'customers:manage']],
  ] as const) {
    const role = await h.app.inject({
      method: 'PUT',
      url: `/api/v1/admin/admin-roles/${code}`,
      cookies: ADMIN,
      payload: { code, name: code, permissions: [...permissions] },
    });
    expect(role.statusCode, role.body).toBe(200);
    em.create(AdminUser, {
      id,
      email: `${code}-${stamp}@example.test`,
      passwordHash: await hashPassword(STUB_CUSTOMER_PASSWORD),
      firstName: 'Write',
      lastName: 'Permission',
      adminRoleId: (role.json() as { data: { id: string } }).data.id,
      status: 'active',
    });
  }
  await em.flush();
  ADMIN_COOKIES[HOLDER_SESSION.b2b_session] = { adminUserId: HOLDER };
  ADMIN_COOKIES[NON_HOLDER_SESSION.b2b_session] = { adminUserId: NON_HOLDER };
}, 180_000);

afterAll(async () => {
  delete ADMIN_COOKIES[HOLDER_SESSION.b2b_session];
  delete ADMIN_COOKIES[NON_HOLDER_SESSION.b2b_session];
  await server?.close();
});

describe('writePermission over HTTP — the composed admin_roles checker (#2103)', () => {
  describe('a field-set override: organization.vatStatus', () => {
    it('lets an administrator who holds the code change the field', async () => {
      const id = await createOrganization(`Write permission holder ${stamp}`);
      const res = await patchAs(HOLDER_SESSION, id, { vatStatus: 'reverse_charge' });
      expect(res.statusCode, res.body).toBe(200);
      expect((await stored(id)).vatStatus).toBe('reverse_charge');
      expect(await patchEntries(id)).toBe(1);
    });

    it('refuses an administrator who lacks it with 403 FIELD_WRITE_FORBIDDEN, writing nothing', async () => {
      const id = await createOrganization(`Write permission refused ${stamp}`);
      const before = (await stored(id)).vatStatus;
      const res = await patchAs(NON_HOLDER_SESSION, id, { vatStatus: 'reverse_charge' });
      expect(res.statusCode, res.body).toBe(403);
      expect(res.json().error).toMatchObject({
        code: 'FIELD_WRITE_FORBIDDEN',
        details: [expect.objectContaining({ path: 'vatStatus', permission: FORM_EXTENSION_FIXTURE_IDENTITY_PERMISSION, reason: 'missing-permission' })],
      });
      expect((await stored(id)).vatStatus).toBe(before);
      expect(await patchEntries(id)).toBe(0);
    });
  });

  describe('a slot: fieldSlotHook writePermissions on customerNumber', () => {
    it('lets an administrator who holds the code write the slot field', async () => {
      const id = await createOrganization(`Slot permission holder ${stamp}`);
      const res = await patchAs(HOLDER_SESSION, id, { extensions: { [FIXTURE]: { customerNumber: 'ERP-2103' } } });
      expect(res.statusCode, res.body).toBe(200);
      expect((await profileOf(id))?.customerNumber).toBe('ERP-2103');
      expect(await patchEntries(id)).toBe(1);
    });

    it('refuses an administrator who lacks it with 403 FIELD_WRITE_FORBIDDEN, rolling the write back', async () => {
      const id = await createOrganization(`Slot permission refused ${stamp}`);
      const res = await patchAs(NON_HOLDER_SESSION, id, { extensions: { [FIXTURE]: { customerNumber: 'ERP-2103' } } });
      expect(res.statusCode, res.body).toBe(403);
      expect(res.json().error).toMatchObject({
        code: 'FIELD_WRITE_FORBIDDEN',
        details: [
          expect.objectContaining({
            path: `extensions.${FIXTURE}.customerNumber`,
            permission: FORM_EXTENSION_FIXTURE_IDENTITY_PERMISSION,
            reason: 'missing-permission',
          }),
        ],
      });
      expect(await profileOf(id)).toBeNull();
      expect(await patchEntries(id)).toBe(0);
    });

    it('serves the guard to the admin as the organization forms’ slotPermissions, and nothing for the unguarded key (#2099)', async () => {
      const res = await h.app.inject({ method: 'GET', url: '/api/v1/admin/effective-forms', cookies: NON_HOLDER_SESSION });
      expect(res.statusCode, res.body).toBe(200);
      const forms = (res.json() as { forms: { id: string; slotPermissions?: { key: string; writePermission: string }[] }[] }).forms;
      for (const id of ['organization.create', 'organization.edit']) {
        const form = forms.find((candidate) => candidate.id === id);
        expect(form, id).toBeDefined();
        expect(form!.slotPermissions, id).toEqual([{ key: `${FIXTURE}.customerNumber`, writePermission: FORM_EXTENSION_FIXTURE_IDENTITY_PERMISSION }]);
      }
    });

    it('asks nothing of a slot field without a guard: the dispatch policy is written by either', async () => {
      const id = await createOrganization(`Slot unguarded ${stamp}`);
      const res = await patchAs(NON_HOLDER_SESSION, id, { extensions: { [FIXTURE]: { dispatchPolicy: 'any-warehouse' } } });
      expect(res.statusCode, res.body).toBe(200);
      expect((await profileOf(id))?.dispatchPolicy).toBe('any-warehouse');
    });
  });
});
