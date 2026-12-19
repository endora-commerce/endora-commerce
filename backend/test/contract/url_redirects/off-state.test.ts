import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Queue, Worker, type Job } from 'bullmq';
import { Redis } from 'ioredis';
import { SalesChannel } from '@endora-commerce/platform/kernel';
import { defineModuleWorker } from '../../../src/kernel/lifecycle/plugin-helpers.js';
import { expectModuleAbsent, withModuleOff } from '../../helpers/off-state.js';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';

/**
 * `url_redirects` off-state — Constitution XVII, `specs/213-url-redirects/` T020, research R-7.
 *
 * With the module off on either axis (operator deactivation through `url_redirects.enabled`, or
 * platform-unavailable) every route it owns answers `503 MODULE_DISABLED`, the presence projection
 * reports it absent (so no palette action, nav entry or settings group reaches the admin), its
 * settings are not editable, its rules are untouched, and switching it back on restores all of it.
 *
 * The admin rule, channel and not-found routes and the storefront map, resolve and telemetry
 * routes are declared here. The maintenance worker's telemetry job taken while the module is off is
 * left waiting, never failed, and runs once the module is back (T107, the telemetry half).
 *
 * Independence (ruling OQ-1): product former-key resolution belongs to `catalog` and follows
 * `seo`, so it answers the same with this module on or off; and with `seo` off this module's
 * routes still answer.
 */
describe('url_redirects off-state (213 T020)', () => {
  let h: BackendServerHandle;
  const admin = { b2b_session: 'stub-admin-session' };
  const BASE = '/api/v1/admin/url-redirects';
  let ruleId: string;
  let channelId: string;

  beforeAll(async () => {
    h = await setupBackendServer();
    channelId = (await h.em().findOneOrFail(SalesChannel, { systemDefault: true })).id;
    const created = await h.app.inject({
      method: 'POST',
      url: `${BASE}/rules`,
      cookies: admin,
      payload: { salesChannelId: channelId, languageCode: null, matchType: 'exact', source: `/off-${randomUUID()}`, target: { kind: 'path', path: '/on' } },
    });
    expect(created.statusCode, created.body).toBe(201);
    ruleId = (created.json() as { data: { id: string } }).data.id;
  });

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  it('is absent from every surface while off, on both axes, and restored after', async () => {
    await expectModuleAbsent(h, 'url_redirects', {
      routes: [
        { url: `${BASE}/rules`, cookies: admin },
        { url: `${BASE}/rules/${ruleId}`, cookies: admin },
        { method: 'POST', url: `${BASE}/rules`, cookies: admin, payload: { junk: true } },
        { method: 'PATCH', url: `${BASE}/rules/${ruleId}`, cookies: admin, payload: { junk: true } },
        { method: 'DELETE', url: `${BASE}/rules/${randomUUID()}`, cookies: admin },
        { method: 'POST', url: `${BASE}/rules/bulk`, cookies: admin, payload: { junk: true } },
        { method: 'POST', url: `${BASE}/rules/validate`, cookies: admin, payload: { junk: true } },
        { method: 'POST', url: `${BASE}/rules/check-url`, cookies: admin, payload: { junk: true } },
        { url: `${BASE}/channels`, cookies: admin },
        { url: `${BASE}/target-entity-types`, cookies: admin },
        { url: `${BASE}/not-found?channelId=${channelId}`, cookies: admin },
        { method: 'POST', url: `${BASE}/not-found/${randomUUID()}/dismiss`, cookies: admin },
        { url: '/api/v1/storefront/url-redirects/map' },
        { method: 'POST', url: '/api/v1/storefront/url-redirects/resolve', payload: { path: '/x', search: '', language: null } },
        { method: 'POST', url: '/api/v1/storefront/url-redirects/telemetry', payload: { notFound: [] } },
      ],
      adminPresence: { cookies: admin },
      settingWrite: { code: 'url_redirects.case_sensitive', value: true, cookies: admin },
    });
  });

  it('leaves the rules untouched while off', async () => {
    await withModuleOff('url_redirects', 'deactivated', async () => {
      const res = await h.app.inject({ method: 'GET', url: `${BASE}/rules/${ruleId}`, cookies: admin });
      expect(res.statusCode).toBe(503);
    });
    const res = await h.app.inject({ method: 'GET', url: `${BASE}/rules/${ruleId}`, cookies: admin });
    expect(res.statusCode).toBe(200);
    expect(res.json().data).toMatchObject({ id: ruleId, target: { kind: 'path', path: '/on' }, version: 1 });
  });

  it('leaves product former-key resolution to catalog: the same answer on and off', async () => {
    const probe = () =>
      h.app.inject({
        method: 'GET',
        url: `/api/v1/catalog/products/resolve/no-such-key-${randomUUID().slice(0, 8)}`,
        headers: { 'x-sales-channel': 'default' },
      });
    const on = await probe();
    const off = await withModuleOff('url_redirects', 'deactivated', probe);
    expect(off.statusCode).toBe(on.statusCode);
    expect(off.json().error?.code).toBe(on.json().error?.code);
    expect(off.json().error?.code).not.toBe('MODULE_DISABLED');
  });

  it('refuses telemetry while off and records nothing of it (T107)', async () => {
    const path = `/off-telemetry-${randomUUID()}`;
    const at = new Date().toISOString();
    await withModuleOff('url_redirects', 'deactivated', async () => {
      const res = await h.app.inject({
        method: 'POST',
        url: '/api/v1/storefront/url-redirects/telemetry',
        payload: { notFound: [{ path, count: 1, firstAt: at, lastAt: at }], hits: [{ ruleId, count: 5, lastAt: at }] },
      });
      expect(res.statusCode).toBe(503);
      expect(res.json().error.code).toBe('MODULE_DISABLED');
    });
    await h.container.resolve<{ persistTelemetry(): Promise<unknown> }>('urlRedirectMaintenanceService').persistTelemetry();
    const logged = await h.app.inject({ method: 'GET', url: `${BASE}/not-found?channelId=${channelId}&includeDismissed=true&limit=200`, cookies: admin });
    expect(logged.statusCode, logged.body).toBe(200);
    expect((logged.json().data as Array<{ path: string }>).map((entry) => entry.path)).not.toContain(path);
    const rule = await h.app.inject({ method: 'GET', url: `${BASE}/rules/${ruleId}`, cookies: admin });
    expect(rule.json().data.hitCount).toBe(0);
  });

  it('leaves the maintenance worker\'s telemetry job waiting while off, not failed, and runs it once back (T107)', async () => {
    const url = process.env['REDIS_URL'] ?? 'redis://localhost:6379';
    const connection = new Redis(url, { maxRetriesPerRequest: null });
    const workerConnection = new Redis(url, { maxRetriesPerRequest: null });
    // The module's queue name, under a prefix of this run's own, so no other process consumes it.
    const prefix = `bull-213-off-${randomUUID().slice(0, 8)}`;
    const queue = new Queue('url_redirects.maintenance', { connection, prefix });
    const ran: string[] = [];
    const processor = h.container.resolve<(job: Pick<Job, 'name'>) => Promise<void>>('urlRedirectMaintenanceProcessor');
    const worker = defineModuleWorker(
      'url_redirects',
      new Worker(
        'url_redirects.maintenance',
        async (job) => {
          await processor(job);
          ran.push(job.name);
        },
        { connection: workerConnection, prefix, concurrency: 1 },
      ),
    );
    const settle = async (ms: number, expected: number) => {
      const deadline = Date.now() + ms;
      while (Date.now() < deadline && ran.length < expected) await new Promise((resolve) => setTimeout(resolve, 25));
      return ran.length;
    };
    try {
      await worker.waitUntilReady();
      await queue.add('telemetry', {});
      expect(await settle(10_000, 1)).toBe(1);

      await withModuleOff('url_redirects', 'deactivated', async () => {
        await queue.add('telemetry', {});
        expect(await settle(3_000, 2), 'the telemetry job ran while the module was off').toBe(1);
        const counts = await queue.getJobCounts('waiting', 'active', 'delayed', 'failed');
        expect(counts['failed'], 'the job was failed rather than left waiting').toBe(0);
        expect((counts['waiting'] ?? 0) + (counts['delayed'] ?? 0) + (counts['active'] ?? 0)).toBe(1);
      });
      expect(await settle(20_000, 2)).toBe(2);
      expect(ran).toEqual(['telemetry', 'telemetry']);
    } finally {
      await worker.close();
      await queue.obliterate({ force: true }).catch(() => undefined);
      await queue.close();
      await connection.quit();
      await workerConnection.quit();
    }
  }, 60_000);

  it('keeps answering with seo off (the switches are independent)', async () => {
    await withModuleOff('seo', 'deactivated', async () => {
      const res = await h.app.inject({ method: 'GET', url: `${BASE}/rules/${ruleId}`, cookies: admin });
      expect(res.statusCode).toBe(200);
    });
  });
});
