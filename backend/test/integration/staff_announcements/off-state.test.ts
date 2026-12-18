import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Redis } from 'ioredis';
import { ModuleDepGraph, ModuleLifecycleOrchestrator, type LoadedManifestRegistry } from '@endora-commerce/platform/lifecycle';
import { AuditLogService, ModuleRegistration } from '@endora-commerce/platform/composition';
import { effectiveState } from '../../../src/kernel/lifecycle/effective-state.js';
import { registryCache } from '../../../src/kernel/lifecycle/registry-cache.js';
import { REGISTERED_MANIFESTS } from '../../../src/lifecycle/registered-manifests.js';
import { expectModuleAbsent, withModuleOff, type OffStateAxis } from '../../helpers/off-state.js';
import { setupTestDb, type TestDb } from '../../helpers/test-db.js';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { servedActions } from '../../contract/projects/palette-actions-shared.js';
import { ADMIN, makeAdmin, makeRole, publish, switchOnStaffAnnouncements } from './fixtures.js';

/**
 * `staff_announcements` off-state — Constitution XVII, FR-022, FR-022a
 * (`specs/212-staff-announcements/` tasks.md T055), on both axes.
 *
 * The module ships switched off: on a fresh install (no stored activation)
 * it is absent until an operator switches it on. While off, every route
 * answers 503 `MODULE_DISABLED`, its setting is served read-only and refuses
 * a write, and its bell entries are absent from the bell's
 * list and unread count; switching it back on restores every row, read
 * record and unread bell entry. It needs the bell: switching the bell off
 * while announcements are on is refused, switching announcements on while
 * the bell is off is refused, and `module:disable admin_notifications
 * --cascade` takes announcements down with it.
 *
 * The palette actions T061 declares are asserted present, absent on both axes
 * and back (T058). The sidebar rows and screens are the admin's half —
 * `admin/test/modules/staff_announcements/off-state.test.tsx` — which the shell
 * draws from the presence projection `expectModuleAbsent` checks here.
 */

/** A file-local literal, so `check:off-state-coverage` can read the subject of each call below. */
const MODULE_ID = 'staff_announcements';
const API = '/api/v1/admin/staff-announcements';
const MINE = '/api/v1/admin/my-announcements';
const NOTHING = '00000000-0000-4000-8000-000000021255';
const AXES: readonly OffStateAxis[] = ['deactivated', 'platform-unavailable'];
const ALL_IDS = REGISTERED_MANIFESTS.map((entry) => entry.manifest.id);

/** Every route the module serves. Path ids name nothing and write bodies are refused, so the "on" phases write nothing. */
const PROBES = [
  { method: 'GET' as const, url: API, cookies: ADMIN },
  { method: 'GET' as const, url: `${API}/form-defaults`, cookies: ADMIN },
  { method: 'GET' as const, url: `${API}/audience-options`, cookies: ADMIN },
  { method: 'POST' as const, url: API, cookies: ADMIN, payload: { title: 7 } },
  { method: 'GET' as const, url: `${API}/${NOTHING}`, cookies: ADMIN },
  { method: 'PATCH' as const, url: `${API}/${NOTHING}`, cookies: ADMIN, payload: {} },
  { method: 'DELETE' as const, url: `${API}/${NOTHING}?expectedVersion=1`, cookies: ADMIN },
  { method: 'POST' as const, url: `${API}/${NOTHING}/publish`, cookies: ADMIN, payload: {} },
  { method: 'POST' as const, url: `${API}/${NOTHING}/withdraw`, cookies: ADMIN, payload: {} },
  { method: 'GET' as const, url: `${API}/${NOTHING}/report`, cookies: ADMIN },
  { method: 'GET' as const, url: MINE, cookies: ADMIN },
  { method: 'POST' as const, url: `${MINE}/${NOTHING}/open`, cookies: ADMIN, payload: {} },
  { method: 'POST' as const, url: `${MINE}/${NOTHING}/acknowledge`, cookies: ADMIN, payload: {} },
];

/** The modules that depend on `moduleId`, by their manifests. */
function dependantsOf(moduleId: string): string[] {
  return REGISTERED_MANIFESTS.filter((entry) => (entry.manifest.dependencies ?? []).includes(moduleId)).map(
    (entry) => entry.manifest.id,
  );
}

describe('staff_announcements off-state (Constitution XVII, FR-022)', () => {
  let h: BackendServerHandle;

  const flip = (moduleId: string, active: boolean) =>
    h.app.inject({
      method: 'POST',
      url: `/api/v1/admin/modules/${moduleId}/activation`,
      cookies: ADMIN,
      payload: { active },
    });
  /**
   * The module's ordinary setting as the settings API serves it: whether it is
   * editable. The platform serves an off module's group read-only — its
   * activation control must stay reachable — and never editable; hiding the
   * group on the Settings screen is the admin UI's (T058/T079).
   */
  const defaultSettingEditable = async (): Promise<boolean | undefined> => {
    const res = await h.app.inject({ method: 'GET', url: '/api/v1/admin/settings?groupCode=staff_announcements', cookies: ADMIN });
    expect(res.statusCode, res.body).toBe(200);
    const groups = (res.json() as { groups: Array<{ code: string; settings: Array<{ code: string; editable: boolean }> }> })
      .groups;
    return groups
      .find((group) => group.code === 'staff_announcements')
      ?.settings.find((setting) => setting.code === 'staff_announcements.acknowledgement_required_default')?.editable;
  };
  const bellOf = async (cookies: Record<string, string>) => {
    const res = await h.app.inject({ method: 'GET', url: '/api/v1/admin/notifications?limit=100', cookies });
    expect(res.statusCode, res.body).toBe(200);
    return res.json() as { items: Array<{ subjectType: string | null; subjectId: string | null; isRead: boolean }>; unreadCount: number };
  };

  beforeAll(async () => {
    h = await setupBackendServer();
  });

  afterAll(async () => {
    // Back to the harness's seeded state for whatever runs next in this process.
    registryCache.__setEnabledForTesting(ALL_IDS);
    await teardownBackendServer(h);
  });

  it('a fresh install has no stored activation: absent, its setting not editable, until switched on', async () => {
    await h
      .em()
      .getConnection()
      .execute(`update "settings" set "global_value" = null where "code" = 'staff_announcements.enabled'`);
    const [row] = await h
      .em()
      .getConnection()
      .execute<Array<{ default_value: unknown; global_value: unknown }>>(
        `select "default_value", "global_value" from "settings" where "code" = 'staff_announcements.enabled'`,
      );
    expect(row).toEqual({ default_value: false, global_value: null });
    await registryCache.__refreshActivationForTesting(h.em);

    expect(effectiveState.isPresent(MODULE_ID)).toBe(false);
    for (const probe of PROBES) {
      const res = await h.app.inject(probe);
      expect(res.statusCode, `${probe.method} ${probe.url}`).toBe(503);
      expect((res.json() as { error: { code: string } }).error.code).toBe('MODULE_DISABLED');
    }
    expect(await defaultSettingEditable()).not.toBe(true);
    const write = await h.app.inject({
      method: 'PUT',
      url: '/api/v1/admin/settings/staff_announcements.acknowledgement_required_default/value',
      cookies: ADMIN,
      payload: { scope: 'all', value: true },
    });
    expect(write.statusCode, write.body).toBe(400);
    expect((write.json() as { error: { code: string } }).error.code).toBe('MODULE_SETTING_READ_ONLY');

    await switchOnStaffAnnouncements(h);
    expect(effectiveState.isPresent(MODULE_ID)).toBe(true);
    for (const probe of PROBES) {
      const res = await h.app.inject(probe);
      expect(res.statusCode, `${probe.method} ${probe.url}`).not.toBe(503);
    }
    expect(await defaultSettingEditable()).toBe(true);
  });

  it('is absent from every surface while off, and restored after, on both axes', async () => {
    await switchOnStaffAnnouncements(h);
    await expectModuleAbsent(h, MODULE_ID, {
      routes: PROBES,
      settingWrite: { code: 'staff_announcements.acknowledgement_required_default', value: true, cookies: ADMIN },
      adminPresence: { cookies: ADMIN },
    });
  });

  it.each(AXES)('offers its three palette actions while on, none while %s, and all three after (T058)', async (axis) => {
    await switchOnStaffAnnouncements(h);
    const ACTIONS = ['new-staff-announcement', 'open-my-announcements', 'open-staff-announcements'];
    expect(Object.keys(await servedActions(h, MODULE_ID))).toEqual(ACTIONS);

    await withModuleOff(MODULE_ID, axis, async () => {
      expect(await servedActions(h, MODULE_ID)).toEqual({});
    });

    expect(Object.keys(await servedActions(h, MODULE_ID))).toEqual(ACTIONS);
  });

  it.each(AXES)('while %s: announcement bell entries leave the list and the unread count; re-enabling restores rows, reads and unread entries', async (axis) => {
    await switchOnStaffAnnouncements(h);
    const role = await makeRole(h, []);
    const reader = await makeAdmin(h, { roleId: role.id });
    const opened = await publish(h, { title: 'Opened', audience: [{ kind: 'role', refId: role.id }] });
    const unread = await publish(h, { title: 'Unread', audience: [{ kind: 'role', refId: role.id }] });
    expect((await h.app.inject({ method: 'POST', url: `${MINE}/${opened.id}/open`, cookies: reader.cookies, payload: {} })).statusCode).toBe(200);

    const before = await bellOf(reader.cookies);
    const ours = (bell: Awaited<ReturnType<typeof bellOf>>) =>
      bell.items.filter((item) => item.subjectType === 'staff_announcement').map((item) => [item.subjectId, item.isRead]);
    expect(ours(before)).toEqual(expect.arrayContaining([[opened.id, true], [unread.id, false]]));
    const rowsBefore = await h
      .em()
      .getConnection()
      .execute(
        `select announcement_id, admin_user_id, first_read_at, acknowledged_at from staff_announcement_recipients
          where admin_user_id = ? order by announcement_id`,
        [reader.adminUserId],
      );

    await withModuleOff(MODULE_ID, axis, async () => {
      const off = await bellOf(reader.cookies);
      expect(ours(off)).toEqual([]);
      expect(off.unreadCount).toBe(before.unreadCount - 1);
    });

    const after = await bellOf(reader.cookies);
    expect(ours(after)).toEqual(ours(before));
    expect(after.unreadCount).toBe(before.unreadCount);
    const rowsAfter = await h
      .em()
      .getConnection()
      .execute(
        `select announcement_id, admin_user_id, first_read_at, acknowledged_at from staff_announcement_recipients
          where admin_user_id = ? order by announcement_id`,
        [reader.adminUserId],
      );
    expect(rowsAfter).toEqual(rowsBefore);
    const mine = await h.app.inject({ method: 'GET', url: MINE, cookies: reader.cookies });
    expect((mine.json() as { items: Array<{ id: string }> }).items.map((item) => item.id).sort()).toEqual(
      [opened.id, unread.id].sort(),
    );
  });

  describe('needs the bell (FR-022a)', () => {
    const others = dependantsOf('admin_notifications').filter((id) => id !== MODULE_ID);

    afterAll(async () => {
      registryCache.__setEnabledForTesting(ALL_IDS);
      // Whatever a case left stored, the bell ends on and announcements on.
      expect((await flip('admin_notifications', true)).statusCode).toBeLessThan(500);
      await switchOnStaffAnnouncements(h);
    });

    it('switching the bell off while announcements are on is refused 409 MODULE_DEPENDENTS_PRESENT naming them', async () => {
      expect(dependantsOf('admin_notifications')).toContain(MODULE_ID);
      // Only announcements stand in the way: the bell's other dependants are not installed here.
      registryCache.__setEnabledForTesting(ALL_IDS.filter((id) => !others.includes(id)));
      await switchOnStaffAnnouncements(h);

      const res = await flip('admin_notifications', false);
      expect(res.statusCode, res.body).toBe(409);
      const error = (res.json() as { error: { code: string; details: { blockedBy: string[] } } }).error;
      expect(error.code).toBe('MODULE_DEPENDENTS_PRESENT');
      expect(error.details.blockedBy).toEqual([MODULE_ID]);
      expect(effectiveState.isPresent('admin_notifications')).toBe(true);
    });

    it('switching announcements on while the bell is off is refused 409 MODULE_DEPENDENCIES_ABSENT; the bell back on leaves announcements off', async () => {
      registryCache.__setEnabledForTesting(ALL_IDS.filter((id) => !others.includes(id)));
      expect((await flip(MODULE_ID, false)).statusCode).toBe(200);
      const bellOff = await flip('admin_notifications', false);
      expect(bellOff.statusCode, bellOff.body).toBe(200);

      const res = await flip(MODULE_ID, true);
      expect(res.statusCode, res.body).toBe(409);
      const error = (res.json() as { error: { code: string; details: { missing: string[] } } }).error;
      expect(error.code).toBe('MODULE_DEPENDENCIES_ABSENT');
      expect(error.details.missing).toContain('admin_notifications');
      expect(effectiveState.isPresent(MODULE_ID)).toBe(false);

      expect((await flip('admin_notifications', true)).statusCode).toBe(200);
      expect(effectiveState.isPresent('admin_notifications')).toBe(true);
      expect(effectiveState.isPresent(MODULE_ID)).toBe(false);
    });
  });
});

/**
 * The platform axis: `module:disable admin_notifications --cascade` disables
 * announcements too. Run on its own database through the lifecycle
 * orchestrator, over the real manifests' dependency graph, after the server
 * above has been torn down.
 */
describe('module:disable admin_notifications --cascade', () => {
  let db: TestDb;
  let redis: Redis;

  beforeAll(async () => {
    db = await setupTestDb();
    redis = new Redis(process.env['REDIS_URL'] ?? 'redis://localhost:6379', { maxRetriesPerRequest: null });
  }, 60_000);

  afterAll(async () => {
    redis.disconnect();
    await db.close();
  });

  it('disables staff_announcements with the bell', async () => {
    await db.beginTx();
    try {
      const pair = ['admin_notifications', MODULE_ID];
      const manifests = REGISTERED_MANIFESTS.filter((entry) => pair.includes(entry.manifest.id));
      expect(manifests).toHaveLength(2);
      // The real edge, kept; the other dependencies are not installed in this registry.
      const scoped = manifests.map((entry) => ({
        ...entry.manifest,
        dependencies: (entry.manifest.dependencies ?? []).filter((id) => pair.includes(id)),
      }));
      expect(scoped.find((m) => m.id === MODULE_ID)?.dependencies).toEqual(['admin_notifications']);
      const registry: LoadedManifestRegistry = {
        modules: new Map(scoped.map((manifest) => [manifest.id, { manifest, filePath: '<test>' }])) as never,
        graph: new ModuleDepGraph(scoped as never),
        participants: [],
      };
      const em = db.em();
      await em.nativeDelete(ModuleRegistration, { moduleId: { $in: pair } });
      const now = new Date();
      for (const moduleId of pair) {
        em.create(ModuleRegistration, {
          moduleId,
          state: 'installed',
          version: '1.0.0',
          installedAt: now,
          lastStateChangeAt: now,
          lastInstallFailedAt: null,
          lastInstallError: null,
        });
      }
      await em.flush();

      const orchestrator = new ModuleLifecycleOrchestrator({
        orm: db.orm,
        redis,
        em: () => db.em(),
        auditLog: new AuditLogService(() => db.em()),
        registry,
      });
      const result = await orchestrator.disable('admin_notifications', { cascade: true });
      expect(result.state).toBe('disabled');
      expect(result.cascaded).toContain(MODULE_ID);
      for (const moduleId of pair) {
        expect((await db.em().findOne(ModuleRegistration, { moduleId }))?.state).toBe('disabled');
      }
    } finally {
      await db.rollbackTx();
    }
  }, 30_000);
});
