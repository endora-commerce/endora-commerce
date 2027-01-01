import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { defineModuleSettingsManifest } from '@endora-commerce/contracts';
import {
  AuditLogEntry,
  SalesChannel,
  Setting,
  SettingGroup,
  SettingValue,
} from '@endora-commerce/platform/kernel';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { ManifestReconciler } from '../../../src/kernel/settings/manifest-reconciler.js';
import { TEST_ADMIN_ID } from '../../helpers/test-actors.js';

/**
 * Issue #2474 — the settings writes are Commands (Constitution XIII). Over
 * HTTP: each write leaves the entries it left before — one per channel a value
 * write or a reset touches, one per change of a group — and each now names the
 * operator the Command Bus resolves from the request, with the request's
 * address, user agent and id, as every admin Command entry does. A refused
 * write changes nothing and records nothing.
 */
const ADMIN = { b2b_session: 'stub-admin-session' };
const OWNER = 'c2474_settings';
const CODE = 'c2474_settings.url';
const GROUP = 'c2474_group';
const META = { remoteAddress: '203.0.113.74', headers: { 'user-agent': 'issue-2474-agent/1.0' } };

describe('settings writes run as Commands (#2474)', () => {
  let h: BackendServerHandle;
  let settingId: string;

  beforeAll(async () => {
    h = await setupBackendServer();
    await new ManifestReconciler(h.em()).apply([
      defineModuleSettingsManifest({
        moduleCode: OWNER,
        groups: [],
        settings: [{ code: CODE, name: 'URL', valueType: 'string', defaultValue: 'https://default.example' }],
      }),
    ]);
    settingId = (await h.em().fork().findOneOrFail(Setting, { code: CODE })).id;
  });

  afterAll(async () => {
    const em = h.em().fork();
    for (const s of await em.find(Setting, { ownerModule: OWNER })) em.remove(s);
    for (const g of await em.find(SettingGroup, { code: GROUP })) em.remove(g);
    await em.flush();
    await teardownBackendServer(h);
  });

  beforeEach(async () => {
    // This file's own setting and group only. Nothing shared is wiped: every
    // assertion below reads entries by this file's object ids, past the count
    // taken before the write it is about.
    const em = h.em().fork();
    const setting = await em.findOneOrFail(Setting, { code: CODE });
    for (const v of await em.find(SettingValue, { setting })) em.remove(v);
    setting.globalValue = null;
    for (const g of await em.find(SettingGroup, { code: GROUP })) em.remove(g);
    await em.flush();
  });

  async function entriesFor(objectType: string, objectId: string): Promise<AuditLogEntry[]> {
    return h.em().fork().find(AuditLogEntry, { objectType, objectId }, { orderBy: { actedAt: 'asc', id: 'asc' } });
  }

  async function channelId(code: string): Promise<string> {
    return (await h.em().fork().findOneOrFail(SalesChannel, { code })).id;
  }

  function expectAdminCommandEntry(entry: AuditLogEntry): void {
    expect({
      actorAdminUserId: entry.actorAdminUserId ?? null,
      ipAddress: entry.ipAddress ?? null,
      userAgent: entry.userAgent ?? null,
      requestId: entry.requestId ?? null,
    }).toEqual({
      actorAdminUserId: TEST_ADMIN_ID,
      ipAddress: META.remoteAddress,
      userAgent: META.headers['user-agent'],
      requestId: expect.any(String),
    });
  }

  function putValue(payload: Record<string, unknown>) {
    return h.app.inject({ method: 'PUT', url: `/api/v1/admin/settings/${CODE}/value`, cookies: ADMIN, payload, ...META });
  }

  it('an all-channels write records one `setting.global_value_set` entry, from the request', async () => {
    const already = (await entriesFor('setting', settingId)).length;

    const r = await putValue({ scope: 'all', value: 'https://new.example' });
    expect(r.statusCode, r.body).toBe(200);

    const rows = (await entriesFor('setting', settingId)).slice(already);
    expect(rows.map((row) => row.action)).toEqual(['setting.global_value_set']);
    expectAdminCommandEntry(rows[0]!);
    expect(rows[0]!.stateAfter).toEqual({ settingCode: CODE, value: 'https://new.example', valueType: 'string' });
  });

  it('a per-channel write records one `setting.value_set` entry per channel, from the request', async () => {
    const retail = await channelId('pl_retail');
    const vip = await channelId('pl_b2b_vip');
    const already = (await entriesFor('setting', settingId)).length;

    const r = await putValue({ scope: 'subset', salesChannelCodes: ['pl_retail', 'pl_b2b_vip'], value: 'https://both.example' });
    expect(r.statusCode, r.body).toBe(200);

    const rows = (await entriesFor('setting', settingId)).slice(already);
    expect(rows.map((row) => row.action)).toEqual(['setting.value_set', 'setting.value_set']);
    expect(rows.map((row) => row.stateAfter?.['salesChannelId']).sort()).toEqual([retail, vip].sort());
    for (const row of rows) expectAdminCommandEntry(row);
  });

  it('a per-channel reset records one `setting.value_reset` entry per channel, from the request', async () => {
    expect((await putValue({ scope: 'subset', salesChannelCodes: ['pl_retail', 'pl_b2b_vip'], value: 'https://x.example' })).statusCode).toBe(200);
    const already = (await entriesFor('setting', settingId)).length;

    const r = await h.app.inject({
      method: 'DELETE',
      url: `/api/v1/admin/settings/${CODE}/values?salesChannelCodes=pl_retail,pl_b2b_vip`,
      cookies: ADMIN,
      ...META,
    });
    expect(r.statusCode, r.body).toBe(200);

    const rows = (await entriesFor('setting', settingId)).slice(already);
    expect(rows.map((row) => row.action)).toEqual(['setting.value_reset', 'setting.value_reset']);
    for (const row of rows) expectAdminCommandEntry(row);
    expect(await h.em().fork().count(SettingValue, { setting: settingId })).toBe(0);
  });

  it('an all-channels reset records one `setting.global_value_reset` entry, from the request', async () => {
    expect((await putValue({ scope: 'all', value: 'https://global.example' })).statusCode).toBe(200);
    const already = (await entriesFor('setting', settingId)).length;

    const r = await h.app.inject({ method: 'DELETE', url: `/api/v1/admin/settings/${CODE}/values`, cookies: ADMIN, ...META });
    expect(r.statusCode, r.body).toBe(200);

    const rows = (await entriesFor('setting', settingId)).slice(already);
    expect(rows.map((row) => row.action)).toEqual(['setting.global_value_reset']);
    expectAdminCommandEntry(rows[0]!);
  });

  it('a stale version is refused, and changes and records nothing', async () => {
    expect((await putValue({ scope: 'all', value: 'https://kept.example' })).statusCode).toBe(200);
    const already = (await entriesFor('setting', settingId)).length;

    const r = await putValue({ scope: 'all', value: 'https://refused.example', expectedVersion: '2000-01-01T00:00:00.000Z' });
    expect(r.statusCode).toBe(409);

    expect((await h.em().fork().findOneOrFail(Setting, { code: CODE })).globalValue).toBe('https://kept.example');
    expect((await entriesFor('setting', settingId)).length).toBe(already);
  });

  it('a group create, a rename with a change of channels, and a delete each record their entries, from the request', async () => {
    const created = await h.app.inject({
      method: 'POST',
      url: '/api/v1/admin/settings/groups',
      cookies: ADMIN,
      payload: { code: GROUP, name: 'Probe group', salesChannelCodes: ['pl_retail'] },
      ...META,
    });
    expect(created.statusCode, created.body).toBe(201);
    const groupId = (created.json() as { id: string }).id;

    const updated = await h.app.inject({
      method: 'PATCH',
      url: `/api/v1/admin/settings/groups/${GROUP}`,
      cookies: ADMIN,
      payload: { name: 'Renamed group', salesChannelCodes: ['pl_b2b_vip'] },
      ...META,
    });
    expect(updated.statusCode, updated.body).toBe(200);

    const deleted = await h.app.inject({ method: 'DELETE', url: `/api/v1/admin/settings/groups/${GROUP}`, cookies: ADMIN, ...META });
    expect(deleted.statusCode, deleted.body).toBe(204);

    const rows = await entriesFor('setting_group', groupId);
    // The rename and the change of channels commit together, so their order
    // within the transaction is not what this asserts.
    expect(rows.map((row) => row.action).sort()).toEqual([
      'setting_group.created',
      'setting_group.deleted',
      'setting_group.renamed',
      'setting_group.rescoped',
    ]);
    for (const row of rows) expectAdminCommandEntry(row);
    const byAction = new Map(rows.map((row) => [row.action, row]));
    expect(byAction.get('setting_group.created')!.stateAfter).toEqual({
      code: GROUP,
      name: 'Probe group',
      salesChannelCodes: ['pl_retail'],
    });
    expect(byAction.get('setting_group.renamed')!.stateAfter).toEqual({ name: 'Renamed group' });
    expect(byAction.get('setting_group.rescoped')!.stateAfter).toEqual({ salesChannelCodes: ['pl_b2b_vip'] });
    expect(byAction.get('setting_group.deleted')!.stateAfter).toEqual({
      reassignedSettings: 0,
      reassignedToGroupCode: 'general',
    });
  });
});
