import { randomUUID } from 'node:crypto';
import { Queue, Worker, type Job } from 'bullmq';
import { Redis } from 'ioredis';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SalesChannel } from '@endora-commerce/platform/kernel';
import { defineModuleWorker } from '../../../src/kernel/lifecycle/plugin-helpers.js';
import { expectModuleAbsent, withModuleOff } from '../../helpers/off-state.js';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { cmsPageSeeder, confineReconcile, type CmsPageSeeder } from '../../integration/url_redirects/helpers.js';
import { URL_REDIRECTS_COMPILE_QUEUE } from '../../../../packages/modules/url_redirects/dist/backend/services/compile-service.js';
import { startCompileWorker } from '../../../../packages/modules/url_redirects/dist/backend/workers/compile.worker.js';
import {
  MAINTENANCE_DAILY_JOB,
  startMaintenanceWorker,
  URL_REDIRECTS_MAINTENANCE_QUEUE,
} from '../../../../packages/modules/url_redirects/dist/backend/workers/maintenance.worker.js';
import {
  RECONCILE_DRAIN_JOB,
  startReconcileWorker,
  URL_REDIRECTS_RECONCILE_QUEUE,
} from '../../../../packages/modules/url_redirects/dist/backend/workers/reconcile.worker.js';
import {
  startTestRunWorker,
  TEST_RUN_JOB,
  URL_REDIRECTS_TEST_RUN_QUEUE,
} from '../../../../packages/modules/url_redirects/dist/backend/workers/test-run.worker.js';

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
        { method: 'POST', url: `${BASE}/rules/bulk/validate`, cookies: admin, payload: { junk: true } },
        { method: 'POST', url: `${BASE}/rules/validate`, cookies: admin, payload: { junk: true } },
        { method: 'POST', url: `${BASE}/rules/check-url`, cookies: admin, payload: { junk: true } },
        { url: `${BASE}/channels`, cookies: admin },
        { url: `${BASE}/target-entity-types`, cookies: admin },
        { url: `${BASE}/not-found?channelId=${channelId}`, cookies: admin },
        { method: 'POST', url: `${BASE}/not-found/${randomUUID()}/dismiss`, cookies: admin },
        { url: '/api/v1/storefront/url-redirects/map' },
        { method: 'POST', url: '/api/v1/storefront/url-redirects/resolve', payload: { path: '/x', search: '', language: null } },
        { method: 'POST', url: '/api/v1/storefront/url-redirects/telemetry', payload: { junk: true } },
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

/**
 * `specs/213-url-redirects/` T107 (User Story 8; Constitution XVII) — what Phase 11 and the
 * automatic redirects add to the off-state:
 *
 * - the tester's routes answer `503 MODULE_DISABLED` while off, on both axes;
 * - the compile, reconcile, tester and maintenance consumers, attached through the platform's
 *   worker seam as `ctx.worker` attaches them, consume nothing while off: each job is left waiting,
 *   none fails, and each runs once the module is back on — against real BullMQ queues under this
 *   run's own key prefix, since the Redis is shared;
 * - a CMS page moved while off creates no rule, and the next reconcile after the return runs in
 *   baseline mode: it records the page's current address and creates nothing.
 *
 * Where the task names a category, a CMS page stands in: the category address source is T041b's,
 * which waits on spec 214 (as in `integration/url_redirects/automatic.test.ts`).
 */
describe('url_redirects off-state — tester, workers and automatic redirects (213 T107)', () => {
  let h: BackendServerHandle;
  let pages: CmsPageSeeder;
  const admin = { b2b_session: 'stub-admin-session' };
  const BASE = '/api/v1/admin/url-redirects';
  const tag = randomUUID().slice(0, 8);
  const channelId = randomUUID();
  const pageId = randomUUID();
  const reconcileQueueStub = { add: async () => ({}), close: async () => undefined, upsertJobScheduler: async () => undefined };
  const sql = (text: string, params: unknown[] = []) => h.em().getConnection().execute(text, params);

  beforeAll(async () => {
    h = await setupBackendServer({
      moduleOverrides: { urlRedirectReconcileQueue: reconcileQueueStub, urlRedirectReconcileKeyPrefix: `url_redirects:test-${tag}:` },
    });
    await sql(
      `insert into sales_channels (id, code, name, default_language, languages, currencies, default_currency, active, prefix_default_language, created_at, updated_at)
       values (?, ?, '{"en-US":"213 off-state"}'::jsonb, 'en-US', '["en-US"]'::jsonb, '["PLN"]'::jsonb, 'PLN', true, false, now(), now())`,
      [channelId, `uro-${tag}`],
    );
    // The reconcile runs here (a pass, and the drain job once back on): this file's channel and page only.
    confineReconcile(h, { channelIds: [channelId], ownIds: () => [pageId] });
    pages = cmsPageSeeder(h, [channelId]);
  }, 60_000);

  afterAll(async () => {
    if (h) {
      await pages.remove([pageId]);
      await sql(`delete from url_redirect_rules where sales_channel_id = ?`, [channelId]);
      await sql(`delete from url_redirect_known_addresses where sales_channel_id = ?`, [channelId]);
      await sql(`delete from url_redirect_channel_states where sales_channel_id = ?`, [channelId]);
      await sql(`delete from sales_channels where id = ?`, [channelId]);
      await teardownBackendServer(h);
    }
  });

  it('answers 503 on every tester route while off, on both axes', async () => {
    const runId = randomUUID();
    await expectModuleAbsent(h, 'url_redirects', {
      routes: [
        { method: 'POST', url: `${BASE}/test-runs/simulate`, cookies: admin, payload: { junk: true } },
        { method: 'POST', url: `${BASE}/test-runs/live`, cookies: admin, payload: { junk: true } },
        { url: `${BASE}/test-runs`, cookies: admin },
        { url: `${BASE}/test-runs/${runId}`, cookies: admin },
        { url: `${BASE}/test-runs/${runId}/results.csv`, cookies: admin },
        { method: 'POST', url: `${BASE}/test-runs/${runId}/cancel`, cookies: admin },
      ],
    });
  });

  it('leaves every job waiting while off — compile, reconcile, tester run, maintenance — and runs them once back on', async () => {
    const url = process.env['REDIS_URL'] ?? 'redis://localhost:6379';
    const prefix = `ur-off-state-${tag}`;
    const connections: Redis[] = [];
    const connect = (): Redis => {
      const c = new Redis(url, { maxRetriesPerRequest: null });
      connections.push(c);
      return c;
    };
    const queues = {
      compile: new Queue(URL_REDIRECTS_COMPILE_QUEUE, { connection: connect(), prefix }),
      reconcile: new Queue(URL_REDIRECTS_RECONCILE_QUEUE, { connection: connect(), prefix }),
      testRun: new Queue(URL_REDIRECTS_TEST_RUN_QUEUE, { connection: connect(), prefix }),
      maintenance: new Queue(URL_REDIRECTS_MAINTENANCE_QUEUE, { connection: connect(), prefix }),
    };
    const ran = { compile: 0, reconcile: 0, testRun: 0, maintenance: 0 };
    const workers: Worker[] = [];
    const attach = (worker: Worker): void => {
      workers.push(defineModuleWorker('url_redirects', worker as never) as unknown as Worker);
    };
    const log = { warn: () => undefined, error: () => undefined };
    try {
      startCompileWorker({ connection: connect(), prefix, attach: attach as never, log, run: async () => void (ran.compile += 1), failed: async (_channelId: string, at: Date) => at });
      await startReconcileWorker({ connection: connect(), prefix, queue: queues.reconcile as never, attach: attach as never, log, run: async () => void (ran.reconcile += 1) });
      startTestRunWorker({ connection: connect(), prefix, attach: attach as never, log, run: async () => void (ran.testRun += 1) });
      await startMaintenanceWorker({ connection: connect(), prefix, queue: queues.maintenance as never, attach: attach as never, log, process: async () => void (ran.maintenance += 1) });
      await Promise.all(workers.map((worker) => worker.waitUntilReady()));
      // The periodic reconcile's scheduler may start one job at once; it is let run before the switch.
      await new Promise((resolve) => setTimeout(resolve, 1_000));

      const before = await withModuleOff('url_redirects', 'deactivated', async () => {
        const snapshot = { ...ran };
        await queues.compile.add('compile', { channelId });
        await queues.reconcile.add(RECONCILE_DRAIN_JOB, { entityType: 'cms_page' });
        await queues.testRun.add(TEST_RUN_JOB, { runId: randomUUID(), rows: [] });
        await queues.maintenance.add(MAINTENANCE_DAILY_JOB, {});
        await new Promise((resolve) => setTimeout(resolve, 2_500));
        expect(ran, 'a consumer ran while the module was off').toEqual(snapshot);
        for (const [name, queue] of Object.entries(queues)) {
          const counts = await queue.getJobCounts('waiting', 'prioritized', 'active', 'failed');
          expect(counts['failed'], `${name}: a job failed rather than waiting`).toBe(0);
          expect(counts['active'], `${name}: a job was taken while off`).toBe(0);
          expect((counts['waiting'] ?? 0) + (counts['prioritized'] ?? 0), `${name}: the job is not waiting`).toBeGreaterThanOrEqual(1);
        }
        return snapshot;
      });

      const deadline = Date.now() + 20_000;
      const drained = () => (Object.keys(ran) as Array<keyof typeof ran>).every((name) => ran[name] > before[name]);
      while (!drained() && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 100));
      expect(drained(), `not every consumer ran once back on: ${JSON.stringify({ before, ran })}`).toBe(true);
    } finally {
      for (const worker of workers) await worker.close();
      for (const queue of Object.values(queues)) {
        await queue.obliterate({ force: true }).catch(() => undefined);
        await queue.close();
      }
      for (const c of connections) c.disconnect();
    }
  }, 60_000);

  it('creates no rule for a CMS page moved while off, and reconciles in baseline mode after the return', async () => {
    const state = h.container.resolve<{ needsBaseline(type: string): Promise<boolean> }>('urlRedirectReconcileState');
    const tracker = h.container.resolve<{ check(): Promise<void> }>('urlRedirectBaselineTracker');
    const reconcile = () => h.container.resolve<{ periodic(): Promise<unknown> }>('urlRedirectReconcileService').periodic();
    const rules = async () =>
      (await sql(`select source_path from url_redirect_rules where sales_channel_id = ? and origin = 'automatic'`, [channelId])) as Array<{ source_path: string }>;

    await pages.page(pageId, `before-${tag}`);
    await reconcile();
    expect(await rules()).toEqual([]);

    await withModuleOff('url_redirects', 'deactivated', async () => {
      await pages.rename(pageId, `moved-${tag}`);
    });

    // The return to present marks the tracking types for a baseline; the next pass is one.
    await tracker.check();
    expect(await state.needsBaseline('cms_page')).toBe(true);
    await reconcile();
    expect(await state.needsBaseline('cms_page')).toBe(false);
    expect(await rules(), 'a move made while off created a redirect').toEqual([]);
    const known = (await sql(`select logical_path from url_redirect_known_addresses where entity_type = 'cms_page' and entity_id = ?`, [pageId])) as Array<{
      logical_path: string;
    }>;
    expect(known.map((row) => row.logical_path)).toEqual([`/moved-${tag}`]);
  });
});

/**
 * `specs/213-url-redirects/` T120 (owner ruling OD-1; `contracts/admin-api.md` §2a; Constitution
 * XVII) — the bulk deletions while the module is off: both routes answer `503 MODULE_DISABLED`, the
 * daily maintenance job is left waiting so no operation row is deleted — the 180 days run on — and,
 * switched back on, the job purges what expired and the undo restores the rules.
 */
describe('url_redirects off-state — bulk deletions and their undo (213 T120, OD-1)', () => {
  let h: BackendServerHandle;
  const admin = { b2b_session: 'stub-admin-session' };
  const BASE = '/api/v1/admin/url-redirects';
  const tag = randomUUID().slice(0, 8);
  let channelId: string;
  const sql = <T extends object = Record<string, unknown>[]>(text: string, params: unknown[] = []) => h.em().getConnection().execute<T>(text, params);

  beforeAll(async () => {
    h = await setupBackendServer();
    channelId = (await h.em().findOneOrFail(SalesChannel, { systemDefault: true })).id;
  });

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  const create = async (source: string): Promise<string> => {
    const res = await h.app.inject({
      method: 'POST',
      url: `${BASE}/rules`,
      cookies: admin,
      payload: { salesChannelId: channelId, languageCode: null, matchType: 'exact', source, target: { kind: 'path', path: `/to-${tag}` } },
    });
    expect(res.statusCode, res.body).toBe(201);
    return (res.json() as { data: { id: string } }).data.id;
  };

  it('answers 503 on both routes while off, on both axes', async () => {
    await expectModuleAbsent(h, 'url_redirects', {
      routes: [
        { url: `${BASE}/operations`, cookies: admin },
        { method: 'POST', url: `${BASE}/operations/${randomUUID()}/undo`, cookies: admin },
      ],
    });
  });

  it('deletes no operation row while off — the daily job waits — and undoes the deletion once back on', async () => {
    const ids = [await create(`/off-undo-1-${tag}`), await create(`/off-undo-2-${tag}`)];
    const deleted = await h.app.inject({ method: 'POST', url: `${BASE}/rules/bulk`, cookies: admin, payload: { ids, action: 'delete' } });
    expect(deleted.statusCode, deleted.body).toBe(200);
    const operationId = (deleted.json() as { data: { operationId: string } }).data.operationId;
    // A second deletion whose 180 days have already passed: the job's to purge, but not while off.
    const expired = randomUUID();
    await sql(
      `insert into url_redirect_operations (id, kind, rule_count, revert_state, expires_at, created_at)
       values (?, 'bulk_delete', 1, '[]', now() - interval '1 day', now() - interval '181 days')`,
      [expired],
    );

    const url = process.env['REDIS_URL'] ?? 'redis://localhost:6379';
    const connection = new Redis(url, { maxRetriesPerRequest: null });
    const workerConnection = new Redis(url, { maxRetriesPerRequest: null });
    const prefix = `bull-213-off-undo-${tag}`;
    const queue = new Queue(URL_REDIRECTS_MAINTENANCE_QUEUE, { connection, prefix });
    const ran: string[] = [];
    const processor = h.container.resolve<(job: Pick<Job, 'name'>) => Promise<void>>('urlRedirectMaintenanceProcessor');
    const worker = defineModuleWorker(
      'url_redirects',
      new Worker(
        URL_REDIRECTS_MAINTENANCE_QUEUE,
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
    const remaining = async () => (await sql<Array<{ id: string }>>(`select id from url_redirect_operations where id in (?, ?)`, [operationId, expired])).map((r) => r.id).sort();
    try {
      await worker.waitUntilReady();
      await withModuleOff('url_redirects', 'deactivated', async () => {
        await queue.add(MAINTENANCE_DAILY_JOB, {});
        expect(await settle(3_000, 1), 'the daily job ran while the module was off').toBe(0);
        const counts = await queue.getJobCounts('waiting', 'active', 'delayed', 'failed');
        expect(counts['failed']).toBe(0);
        expect(await remaining()).toEqual([operationId, expired].sort());
        const undo = await h.app.inject({ method: 'POST', url: `${BASE}/operations/${operationId}/undo`, cookies: admin });
        expect(undo.statusCode).toBe(503);
      });
      expect(await settle(30_000, 1)).toBe(1);
      expect(await remaining()).toEqual([operationId]);
    } finally {
      await worker.close();
      await queue.obliterate({ force: true }).catch(() => undefined);
      await queue.close();
      await connection.quit();
      await workerConnection.quit();
    }

    const undo = await h.app.inject({ method: 'POST', url: `${BASE}/operations/${operationId}/undo`, cookies: admin });
    expect(undo.statusCode, undo.body).toBe(200);
    expect(undo.json().data).toMatchObject({ operationId, undoStatus: 'reverted', restored: 2 });
    for (const id of ids) expect((await h.app.inject({ method: 'GET', url: `${BASE}/rules/${id}`, cookies: admin })).statusCode).toBe(200);
  }, 60_000);
});
