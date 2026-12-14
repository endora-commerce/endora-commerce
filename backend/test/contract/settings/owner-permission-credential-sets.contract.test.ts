import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ERROR_CODES, SettingDtoSchema, SettingsListResponseSchema } from '@endora-commerce/contracts';
import { hashPassword } from '@endora-commerce/platform/kernel';

import { AdminUser } from '../../helpers/package-entities.js';
import { STUB_CUSTOMER_PASSWORD } from '../../helpers/seed-organizations.js';
import { ADMIN_COOKIES } from '../../helpers/test-actors.js';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';

/**
 * The two credential settings that answered to `settings:read` / `settings:write`
 * alone now ask for their owning module's permission as well, over the generic
 * settings routes the Settings screen uses (`GET /api/v1/admin/settings`,
 * `GET …/:code`, `PUT …/:code/value`, `DELETE …/:code/values`):
 *
 * - `organizations.registration.gus_credentials` — `customers:read` to see it,
 *   `customers:manage` to change it;
 * - `prompt_actions.llm_credentials` — `prompt_actions:configure` for both.
 *
 * Real roles over HTTP: one role per case holds `settings:read` and
 * `settings:write` only, the other holds them plus the owner's codes. The routes'
 * own decision table is `routes.admin.permissions.test.ts` in the settings
 * module; this file holds what the manifests declare for these two settings to
 * what the deployment's routes answer.
 */

const SESSION = { b2b_session: 'stub-admin-session' };
const stamp = Date.now().toString().slice(-8);

interface Case {
  readonly code: string;
  readonly ownerPermissions: readonly string[];
  readonly lacker: { readonly id: string; readonly session: { b2b_session: string } };
  readonly holder: { readonly id: string; readonly session: { b2b_session: string } };
}

const CASES: readonly Case[] = [
  {
    code: 'organizations.registration.gus_credentials',
    ownerPermissions: ['customers:read', 'customers:manage'],
    lacker: {
      id: '00000000-0000-4000-8000-000000116101',
      session: { b2b_session: 'stub-116-gus-settings-only-session' },
    },
    holder: {
      id: '00000000-0000-4000-8000-000000116102',
      session: { b2b_session: 'stub-116-gus-owner-session' },
    },
  },
  {
    code: 'prompt_actions.llm_credentials',
    ownerPermissions: ['prompt_actions:configure'],
    lacker: {
      id: '00000000-0000-4000-8000-000000116103',
      session: { b2b_session: 'stub-116-llm-settings-only-session' },
    },
    holder: {
      id: '00000000-0000-4000-8000-000000116104',
      session: { b2b_session: 'stub-116-llm-owner-session' },
    },
  },
];

const SETTINGS_ONLY = ['settings:read', 'settings:write'] as const;

let h: BackendServerHandle;

beforeAll(async () => {
  h = await setupBackendServer();
}, 180_000);

/** One role holding `permissions`, and an administrator in it signed in as `actor.session`. */
async function seedActor(
  roleCode: string,
  actor: Case['lacker'],
  permissions: readonly string[],
): Promise<void> {
  const role = await h.app.inject({
    method: 'PUT',
    url: `/api/v1/admin/admin-roles/${roleCode}`,
    cookies: SESSION,
    payload: { code: roleCode, name: roleCode, permissions: [...permissions] },
  });
  expect(role.statusCode, role.body).toBe(200);
  const em = h.em();
  em.create(AdminUser, {
    id: actor.id,
    email: `${roleCode.replace(/_/g, '-')}-${stamp}@example.test`,
    passwordHash: await hashPassword(STUB_CUSTOMER_PASSWORD),
    firstName: 'Settings',
    lastName: 'Owner',
    adminRoleId: (role.json() as { data: { id: string } }).data.id,
    status: 'active',
  });
  await em.flush();
  ADMIN_COOKIES[actor.session.b2b_session] = { adminUserId: actor.id };
}

afterAll(async () => {
  for (const c of CASES) {
    delete ADMIN_COOKIES[c.lacker.session.b2b_session];
    delete ADMIN_COOKIES[c.holder.session.b2b_session];
  }
  if (h) await teardownBackendServer(h);
});

const listedCodes = async (session: { b2b_session: string }): Promise<string[]> => {
  const res = await h.app.inject({ method: 'GET', url: '/api/v1/admin/settings', cookies: session });
  expect(res.statusCode, res.body).toBe(200);
  return SettingsListResponseSchema.parse(res.json()).groups.flatMap((g) => g.settings.map((s) => s.code));
};

describe.each(CASES.map((c, index) => ({ ...c, index })))('generic settings routes — $code', (c) => {
  const url = `/api/v1/admin/settings/${c.code}`;

  beforeAll(async () => {
    await seedActor(`settings_owner_116_${c.index}_lacker`, c.lacker, SETTINGS_ONLY);
    await seedActor(`settings_owner_116_${c.index}_holder`, c.holder, [...SETTINGS_ONLY, ...c.ownerPermissions]);
  }, 60_000);

  describe('a role holding only settings:read and settings:write', () => {
    it('does not find the setting in the list', async () => {
      expect(await listedCodes(c.lacker.session)).not.toContain(c.code);
    });

    it('is refused GET /:code with 403', async () => {
      const res = await h.app.inject({ method: 'GET', url, cookies: c.lacker.session });
      expect(res.statusCode, res.body).toBe(403);
      expect((res.json() as { error: { code: string } }).error.code).toBe(ERROR_CODES.FORBIDDEN);
    });

    it('is refused PUT /:code/value with 403', async () => {
      const res = await h.app.inject({
        method: 'PUT',
        url: `${url}/value`,
        cookies: c.lacker.session,
        payload: { scope: 'all', value: '' },
      });
      expect(res.statusCode, res.body).toBe(403);
      expect((res.json() as { error: { code: string } }).error.code).toBe(ERROR_CODES.FORBIDDEN);
    });

    it('is refused DELETE /:code/values with 403', async () => {
      const res = await h.app.inject({ method: 'DELETE', url: `${url}/values`, cookies: c.lacker.session });
      expect(res.statusCode, res.body).toBe(403);
      expect((res.json() as { error: { code: string } }).error.code).toBe(ERROR_CODES.FORBIDDEN);
    });
  });

  describe("a role holding settings:* and the owning module's permission", () => {
    it('finds the setting in the list, editable', async () => {
      const res = await h.app.inject({ method: 'GET', url: '/api/v1/admin/settings', cookies: c.holder.session });
      expect(res.statusCode, res.body).toBe(200);
      const row = SettingsListResponseSchema.parse(res.json())
        .groups.flatMap((g) => g.settings)
        .find((s) => s.code === c.code);
      expect(row).toBeDefined();
      expect(row?.missingWritePermission).toBeUndefined();
    });

    it('reads it through GET /:code', async () => {
      const res = await h.app.inject({ method: 'GET', url, cookies: c.holder.session });
      expect(res.statusCode, res.body).toBe(200);
      const dto = SettingDtoSchema.parse(res.json());
      expect(dto.code).toBe(c.code);
      expect(dto.missingWritePermission).toBeUndefined();
    });

    it('writes it through PUT /:code/value and resets it through DELETE /:code/values', async () => {
      const put = await h.app.inject({
        method: 'PUT',
        url: `${url}/value`,
        cookies: c.holder.session,
        payload: { scope: 'all', value: '' },
      });
      expect(put.statusCode, put.body).toBe(200);
      expect(SettingDtoSchema.parse(put.json()).code).toBe(c.code);

      const reset = await h.app.inject({ method: 'DELETE', url: `${url}/values`, cookies: c.holder.session });
      expect(reset.statusCode, reset.body).toBe(200);
    });
  });
});
