import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  ERROR_CODES,
  SettingGroupRowsResponseSchema,
  SettingGroupSummaryDtoSchema,
} from '@endora-commerce/contracts';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { SettingGroup } from '@endora-commerce/platform/kernel';
import { ManifestReconciler } from '../../../src/kernel/settings/manifest-reconciler.js';
import { deepStrict, disagreements } from '../../helpers/strict-schema.js';

/**
 * T032 — Contract test: group CRUD endpoints. Covers create, rename,
 * delete (rejection of `general`).
 */
describe('admin settings group CRUD (T032)', () => {
  let h: BackendServerHandle;

  beforeAll(async () => {
    h = await setupBackendServer();
  });

  afterAll(async () => {
    const em = h.em();
    for (const g of await em.find(SettingGroup, { ownerModule: 'manual' })) em.remove(g);
    await em.flush();
    await teardownBackendServer(h);
  });

  const adminCookie = { b2b_session: 'stub-admin-session' };

  it('creates a manual group with code/name/scope', async () => {
    const r = await h.app.inject({
      method: 'POST',
      url: '/api/v1/admin/settings/groups',
      cookies: adminCookie,
      payload: { code: 'us2_crud_group', name: 'CRUD Group', salesChannelCodes: ['pl_retail'] },
    });
    expect(r.statusCode).toBe(201);
    // Issue #599 §6 — strict copy: a key the reply carries that the contract does not declare fails.
    expect(disagreements(deepStrict(SettingGroupSummaryDtoSchema), r.json())).toEqual([]);
    const body = r.json() as { code: string; name: string; salesChannelCodes: string[] };
    expect(body.code).toBe('us2_crud_group');
    expect(body.salesChannelCodes).toEqual(['pl_retail']);
  });

  it('renames a group', async () => {
    const r = await h.app.inject({
      method: 'PATCH',
      url: '/api/v1/admin/settings/groups/us2_crud_group',
      cookies: adminCookie,
      payload: { name: 'Renamed Group' },
    });
    expect(r.statusCode).toBe(200);
    expect(disagreements(deepStrict(SettingGroupSummaryDtoSchema), r.json())).toEqual([]);
    const body = r.json() as { name: string };
    expect(body.name).toBe('Renamed Group');
  });

  it('refuses an empty name for a group an operator created', async () => {
    const r = await h.app.inject({
      method: 'PATCH',
      url: '/api/v1/admin/settings/groups/us2_crud_group',
      cookies: adminCookie,
      payload: { name: ' ' },
    });
    expect(r.statusCode, r.body).toBe(400);
    expect((r.json() as { error: { code: string } }).error.code).toBe(ERROR_CODES.VALIDATION_FAILED);
  });

  it('lists the groups, each with its setting count, in the published shape', async () => {
    const r = await h.app.inject({
      method: 'GET',
      url: '/api/v1/admin/settings/groups',
      cookies: adminCookie,
    });
    expect(r.statusCode, r.body).toBe(200);
    const body = r.json() as { groups: Array<{ code: string; settingCount: number }> };
    expect(body.groups.find((g) => g.code === 'us2_crud_group')?.settingCount).toBe(0);
    expect(disagreements(deepStrict(SettingGroupRowsResponseSchema), r.json())).toEqual([]);
  });

  // Issue #3869 — a module declares the group's name, and every boot writes that name back.
  it("keeps an operator's name for a module's group past a boot, and gives the module's back when asked", async () => {
    const em = h.em();
    const group = await em.findOneOrFail(SettingGroup, { ownerModule: { $ne: 'manual' }, isSystemProtected: false });
    const { code, name: declared, ownerModule } = group;
    const rename = (name: string) =>
      h.app.inject({ method: 'PATCH', url: `/api/v1/admin/settings/groups/${code}`, cookies: adminCookie, payload: { name } });
    const listed = async (url: string) => {
      const r = await h.app.inject({ method: 'GET', url, cookies: adminCookie });
      const found = (r.json() as { groups: Array<{ code: string; name: string; declaredName?: string }> }).groups.find((g) => g.code === code)!;
      return { name: found.name, declaredName: found.declaredName };
    };

    const renamed = await rename('Our own name');
    expect(renamed.statusCode, renamed.body).toBe(200);
    expect(disagreements(deepStrict(SettingGroupSummaryDtoSchema), renamed.json())).toEqual([]);

    await new ManifestReconciler(h.em()).apply([{ moduleCode: ownerModule, groups: [{ code, name: declared }], settings: [] }]);
    for (const url of ['/api/v1/admin/settings/groups', '/api/v1/admin/settings']) {
      expect(await listed(url)).toEqual({ name: 'Our own name', declaredName: declared });
    }

    expect((await rename('')).statusCode).toBe(200);
    expect(await listed('/api/v1/admin/settings/groups')).toEqual({ name: declared, declaredName: undefined });
  });

  it('rejects deletion of system-protected `general` group with 400 SETTING_GROUP_PROTECTED', async () => {
    const r = await h.app.inject({
      method: 'DELETE',
      url: '/api/v1/admin/settings/groups/general',
      cookies: adminCookie,
    });
    expect(r.statusCode).toBe(400);
    expect((r.json() as { error: { code: string } }).error.code).toBe(
      ERROR_CODES.SETTING_GROUP_PROTECTED,
    );
  });

  it('deletes a manual group with 204', async () => {
    const r = await h.app.inject({
      method: 'DELETE',
      url: '/api/v1/admin/settings/groups/us2_crud_group',
      cookies: adminCookie,
    });
    expect(r.statusCode).toBe(204);
  });

  it('returns 404 SETTING_GROUP_NOT_FOUND for an unknown code', async () => {
    const r = await h.app.inject({
      method: 'PATCH',
      url: '/api/v1/admin/settings/groups/does_not_exist',
      cookies: adminCookie,
      payload: { name: 'x' },
    });
    expect(r.statusCode).toBe(404);
    expect((r.json() as { error: { code: string } }).error.code).toBe(
      ERROR_CODES.SETTING_GROUP_NOT_FOUND,
    );
  });
});
