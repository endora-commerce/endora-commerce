import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { organizationMergePreviewResponseSchema, type OrganizationMergePreviewField } from '@endora-commerce/contracts';
import { hashPassword } from '@endora-commerce/platform/kernel';

import { FORM_EXTENSION_FIXTURE_IDENTITY_PERMISSION } from '../../../src/apps/example/modules/form_extension_fixture/manifest.js';
import { AdminUser } from '../../helpers/package-entities.js';
import { mergeSql } from '../../helpers/organization-merge-conformance.js';
import { ADMIN_COOKIES } from '../../helpers/test-actors.js';
import { STUB_CUSTOMER_PASSWORD } from '../../helpers/seed-organizations.js';
import type { BackendServerHandle } from '../../helpers/test-server.js';
import { ADMIN, FIXTURE, bootOnDeploymentDatabase, setActive, type FixtureServer } from '../../integration/overlay/form-extension-fixture-harness.js';

/**
 * `specs/193-admin-form-extensions/` T107 (issue #2094, D-300.28): the
 * Organization merge preview says, per offered field, whether the requesting
 * administrator may change it — the organization field set's effective
 * `writePermission`, asked of the composed `admin_roles` exactly as the start's
 * field-rule check asks it — so the merge screen locks a choice the start would
 * refuse `403 FIELD_WRITE_FORBIDDEN`.
 *
 * The guard is the `example` deployment's `form_extension_fixture`'s:
 * `organization.vatStatus` carries `writePermission:
 * organizations:change-tax-id` (#2122). `vatStatus` is an offered merge field.
 * The fixture owns a side table, so the server runs on the deployment's own
 * database, as its other contract and integration files do.
 */

const HOLDER = '00000000-0000-4000-8000-000000209401';
const NON_HOLDER = '00000000-0000-4000-8000-000000209402';
const HOLDER_SESSION = { b2b_session: 'stub-2094-holder-session' };
const NON_HOLDER_SESSION = { b2b_session: 'stub-2094-non-holder-session' };
const stamp = Date.now().toString().slice(-8);

let server: FixtureServer;
let h: BackendServerHandle;

const sql = <T = unknown>(statement: string, params: unknown[] = []) => mergeSql<T>(h, statement, params);

/** A live company Organization written straight to its table. */
async function company(name: string, vatStatus: string, legalName: string | null = null): Promise<string> {
  const id = randomUUID();
  await sql(
    `insert into "organizations"
       ("id","name","legal_name","tax_id","status","vat_status","is_personal","registered_address","path",
        "custom_field_values","order_confirmation_emails","created_at","updated_at")
     values (?, ?, ?, ?, 'active', ?, false,
             '{"street":"ul. Prosta 1","city":"Łódź","postalCode":"90-001","country":"PL"}'::jsonb,
             ?, '{}'::jsonb, '[]'::jsonb, now(), now())`,
    [id, name, legalName, `WP${randomUUID().replace(/-/g, '').slice(0, 14).toUpperCase()}`, vatStatus, `/${id}/`],
  );
  return id;
}

async function previewAs(cookies: Record<string, string>, survivorId: string, loserId: string): Promise<Map<string, OrganizationMergePreviewField>> {
  const res = await h.app.inject({
    method: 'POST',
    url: `/api/v1/admin/organizations/${survivorId}/merge-preview`,
    cookies,
    payload: { loserId },
  });
  expect(res.statusCode, res.body).toBe(200);
  const preview = organizationMergePreviewResponseSchema.parse(res.json()).data;
  expect(preview.refusals).toEqual([]);
  return new Map(preview.fields.map((field) => [field.code, field]));
}

const startAs = (cookies: Record<string, string>, survivorId: string, loserId: string, fieldChoices: Record<string, string>) =>
  h.app.inject({
    method: 'POST',
    url: `/api/v1/admin/organizations/${survivorId}/merges`,
    cookies,
    payload: { loserId, acknowledgeIrreversible: true, fieldChoices },
  });

const vatStatusOf = async (id: string): Promise<string> =>
  (await sql<Array<{ vat_status: string }>>(`select "vat_status" from "organizations" where "id" = ?`, [id]))[0]!.vat_status;

beforeAll(async () => {
  server = await bootOnDeploymentDatabase();
  h = server.h;
  await setActive(h, FIXTURE, true);

  // Two administrators who may both merge; only one holds the guard's code.
  const em = h.em().fork();
  for (const [code, id, permissions] of [
    ['org_merge_identity_2094', HOLDER, ['customers:read', 'organizations:merge', FORM_EXTENSION_FIXTURE_IDENTITY_PERMISSION]],
    ['org_merge_2094', NON_HOLDER, ['customers:read', 'organizations:merge']],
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
      firstName: 'Merge',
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

describe('the merge preview reports each offered field’s writePermission (193 T107, #2094)', () => {
  it('reports vatStatus writable for an administrator who holds the code', async () => {
    const survivorId = await company(`Holder survivor ${stamp}`, 'vat_payer', 'Holder Survivor S.A.');
    const loserId = await company(`Holder duplicate ${stamp}`, 'reverse_charge', 'Holder Duplicate S.A.');
    const fields = await previewAs(HOLDER_SESSION, survivorId, loserId);
    expect(fields.get('vatStatus')).toMatchObject({ survivor: 'vat_payer', loser: 'reverse_charge', writable: true });
    expect(fields.get('legalName')).toMatchObject({ writable: true });
  });

  it('reports vatStatus not writable for one who lacks it, and every unguarded field writable', async () => {
    const survivorId = await company(`Non-holder survivor ${stamp}`, 'vat_payer', 'Non-holder Survivor S.A.');
    const loserId = await company(`Non-holder duplicate ${stamp}`, 'reverse_charge', 'Non-holder Duplicate S.A.');
    const fields = await previewAs(NON_HOLDER_SESSION, survivorId, loserId);
    expect(fields.get('vatStatus')).toMatchObject({ writable: false });
    expect(fields.get('legalName')).toMatchObject({ writable: true });
    expect(fields.get('name')).toMatchObject({ writable: true });
  });

  it('agrees with the start: the locked choice is refused 403, the survivor’s value starts', async () => {
    const survivorId = await company(`Agreement survivor ${stamp}`, 'vat_payer');
    const loserId = await company(`Agreement duplicate ${stamp}`, 'reverse_charge');
    expect((await previewAs(NON_HOLDER_SESSION, survivorId, loserId)).get('vatStatus')).toMatchObject({ writable: false });

    const refused = await startAs(NON_HOLDER_SESSION, survivorId, loserId, { vatStatus: 'loser' });
    expect(refused.statusCode, refused.body).toBe(403);
    expect(refused.json().error).toMatchObject({
      code: 'FIELD_WRITE_FORBIDDEN',
      details: [expect.objectContaining({ path: 'vatStatus', permission: FORM_EXTENSION_FIXTURE_IDENTITY_PERMISSION })],
    });

    const started = await startAs(NON_HOLDER_SESSION, survivorId, loserId, { vatStatus: 'survivor' });
    expect(started.statusCode, started.body).toBe(202);
    expect(await vatStatusOf(survivorId)).toBe('vat_payer');
  });

  it('reports the field writable while the module that guards it is off (FR-052)', async () => {
    const survivorId = await company(`Off survivor ${stamp}`, 'vat_payer');
    const loserId = await company(`Off duplicate ${stamp}`, 'reverse_charge');
    await setActive(h, FIXTURE, false);
    try {
      expect((await previewAs(NON_HOLDER_SESSION, survivorId, loserId)).get('vatStatus')).toMatchObject({ writable: true });
    } finally {
      await setActive(h, FIXTURE, true);
    }
  });
});
