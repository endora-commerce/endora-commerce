import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { adminOrganizationDetailSchema } from '@endora-commerce/contracts';
import { hashPassword } from '@endora-commerce/platform/kernel';
import { registryCache } from '../../../src/kernel/lifecycle/registry-cache.js';

import { bootAcmeErpInstance, rewrite, type AcmeErpInstance } from '../../helpers/acme-erp-instance.js';
import { AdminUser, Organization } from '../../helpers/package-entities.js';
import { STUB_CUSTOMER_PASSWORD } from '../../helpers/seed-organizations.js';
import { ADMIN_COOKIES } from '../../helpers/test-actors.js';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';

/**
 * Issue #2248 — an **installed package's** column guarded by a `readPermission`
 * its own manifest declares, booted and served by the harness.
 *
 * The worked example `acme_erp` is installed into a throwaway instance root with
 * two edits to the copy: its manifest declares `acme_erp:read`, and its column
 * extension on `organizations` names that code as its `readPermission`. The boot
 * checks judge the code against the composed manifests, so the server boots only
 * when the harness composes the installed package's manifest as well as its
 * columns — as production does when `ENDORA_INSTANCE_ROOT` names the instance.
 * Before, the harness composed the columns and not the manifest, and refused to
 * boot with `undeclared-read-permission`.
 *
 * The deployment counterpart, on an overlay module's column, is
 * `overlay-column-read-permission.contract.test.ts`.
 */

const MODULE_ID = 'acme_erp';
const PERMISSION = 'acme_erp:read';
const HOLDER = '00000000-0000-4000-8000-000000224801';
const LACKER = '00000000-0000-4000-8000-000000224802';
const HOLDER_SESSION = { b2b_session: 'stub-2248-column-holder-session' };
const LACKER_SESSION = { b2b_session: 'stub-2248-column-lacker-session' };
const SESSION = { b2b_session: 'stub-admin-session' };

let instance: AcmeErpInstance;
let h: BackendServerHandle;
let baseline: string[];
let organizationId: string;
const stamp = Date.now().toString().slice(-8);

function guardWithOwnPermission(packageRoot: string): void {
  rewrite(packageRoot, 'lib/manifest.js', (source) =>
    source.replace(
      "dependencies: ['organizations'],",
      `dependencies: ['organizations'],\n  permissions: [{ code: '${PERMISSION}', module: '${MODULE_ID}', label: 'Read Acme ERP columns' }],`,
    ),
  );
  rewrite(packageRoot, 'lib/backend/columns.js', (source) =>
    source.replace('adminReads: true,', `adminReads: true,\n  readPermission: '${PERMISSION}',`),
  );
}

beforeAll(async () => {
  instance = await bootAcmeErpInstance(guardWithOwnPermission);
  h = await setupBackendServer();
  baseline = registryCache.enabledIds().filter((id) => id !== MODULE_ID);
  registryCache.__setEnabledForTesting([...baseline, MODULE_ID]);

  const em = h.em();
  for (const [code, id, permissions] of [
    ['org_column_lacker_2248', LACKER, ['customers:read']],
    ['org_column_holder_2248', HOLDER, ['customers:read', PERMISSION]],
  ] as const) {
    const role = await h.app.inject({
      method: 'PUT',
      url: `/api/v1/admin/admin-roles/${code}`,
      cookies: SESSION,
      payload: { code, name: code, permissions: [...permissions] },
    });
    expect(role.statusCode, role.body).toBe(200);
    em.create(AdminUser, {
      id,
      email: `${code.replaceAll('_', '-')}-${stamp}@example.test`,
      passwordHash: await hashPassword(STUB_CUSTOMER_PASSWORD),
      firstName: 'Column',
      lastName: 'Permission',
      adminRoleId: (role.json() as { data: { id: string } }).data.id,
      status: 'active',
    });
  }
  ADMIN_COOKIES[HOLDER_SESSION.b2b_session] = { adminUserId: HOLDER };
  ADMIN_COOKIES[LACKER_SESSION.b2b_session] = { adminUserId: LACKER };

  const org = em.create(Organization, {
    name: `Installed Guarded Column ${stamp}`,
    taxId: `PL2248C${stamp}`,
    status: 'active',
    vatStatus: 'vat_payer',
    registeredAddress: { street: 'ul. Kolumnowa 3', city: 'Warszawa', postalCode: '00-224', country: 'PL' },
  });
  em.persist(org);
  await em.flush();
  organizationId = org.id;
  await h.orm.em
    .getConnection()
    .execute(`update "organizations" set "x_acme_erp_erp_code" = ? where "id" = ?`, [`ERP-2248-${stamp}`, organizationId]);
}, 600_000);

afterAll(async () => {
  delete ADMIN_COOKIES[HOLDER_SESSION.b2b_session];
  delete ADMIN_COOKIES[LACKER_SESSION.b2b_session];
  if (baseline) registryCache.__setEnabledForTesting(baseline);
  if (h) await teardownBackendServer(h);
  await instance?.dispose();
});

const detail = (cookies: Record<string, string>) =>
  h.app.inject({
    method: 'GET',
    url: `/api/v1/admin/organizations/${organizationId}?extensions=${MODULE_ID}`,
    cookies,
  });

describe('an installed package’s column guarded by its own permission (#2248)', () => {
  it('serves the column to an administrator who holds the permission', async () => {
    const res = await detail(HOLDER_SESSION);
    expect(res.statusCode, res.body).toBe(200);
    expect(adminOrganizationDetailSchema.parse(res.json().data).extensions).toEqual({
      [MODULE_ID]: { erpCode: `ERP-2248-${stamp}`, creditTier: 0, onboardedVia: null },
    });
  });

  it('omits the key for an administrator who lacks it, and still serves the record', async () => {
    const res = await detail(LACKER_SESSION);
    expect(res.statusCode, res.body).toBe(200);
    expect(adminOrganizationDetailSchema.parse(res.json().data).id).toBe(organizationId);
    expect(res.json().data.extensions).toStrictEqual({});
    expect(res.body).not.toContain(`ERP-2248-${stamp}`);
  });
});
