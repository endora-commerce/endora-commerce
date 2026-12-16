import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import type { PlatformLogger } from '@endora-commerce/platform/kernel';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import {
  WEBSITE_RULE_PASS_LOCK_KEY,
  WR_APPLY_JOB,
  WR_EVALUATE_JOB,
  WR_RECONCILE_JOB,
  WebsiteRulePassFencedError,
  createWebsiteRulePassLock,
  runWebsiteRuleJob,
  type PresenceEpochs,
  type WebsiteRulePassFence,
  type WebsiteRulePassLock,
} from '../../../../packages/modules/product_visibility_rules/src/backend/workers/website-rule-worker.js';
import { ADMIN, call } from './fixtures.js';
import {
  channelMembers,
  clearWebsiteRules,
  createChannel,
  createProduct,
  isMember,
  previewChanges,
  recordMembershipEvents,
  websiteRules,
  websiteRulesFenced,
} from './website-rule-fixtures.js';

/**
 * Spec 202 T156 [real DB] — FR-108, US4-14, US4-15: website-rule membership passes never overlap,
 * and an older pass never writes after a newer one, also when the pass lock lapses mid-pass.
 *
 * The lock (`pg_try_advisory_xact_lock`) is held by a transaction of its own that idles for the
 * length of a pass. Two ways it lapses: the server ends the idle holder (an idle-transaction
 * timeout), or the holder's connection is lost. The first is closed by the holder switching its own
 * timeouts off; the second by a fencing epoch (`website_rule_pass_epochs`): every pass bumps it after
 * taking the lock, and every membership batch reads it `for share` as its first statement and
 * writes nothing once a newer pass has taken over.
 *
 * Harness as the lock cases of `website-rule-timing.test.ts`: the shared server runs no worker, so
 * each case drives the lock and the service as the worker would. The idle timeout is set
 * transaction-locally on the holder (`set local`, standing for a server or role default) — never
 * with `ALTER DATABASE` or `ALTER ROLE`, the test server is shared. The epoch row is never reset or
 * deleted here (R9-N4): every assertion on it is relative.
 */
describe('website rule pass fence (spec 202, T156; FR-108)', () => {
  let h: BackendServerHandle;
  const sql = <T = Record<string, unknown>>(s: string, params: unknown[] = []) => h.orm.em.fork().getConnection().execute<T[]>(s, params);
  const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
  const quietLog = () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }) as unknown as PlatformLogger & { warn: ReturnType<typeof vi.fn> };
  const RED = { match: 'all', conditions: [{ kind: 'attribute_choice', attributeKey: 'color', optionKeys: ['red'] }] };

  /** The committed epoch, as text (a `bigint`). */
  async function epoch(): Promise<string | undefined> {
    const [row] = await sql<{ epoch: string }>(`select "epoch"::text as "epoch" from "website_rule_pass_epochs" where "id" = 1`);
    return row?.epoch;
  }
  const plus = (value: string | undefined, n: number) => String(BigInt(value!) + BigInt(n));

  /**
   * An `emFactory` whose forks begin with an idle-transaction timeout of `ms` — standing for a
   * server or role default, transaction-local, so nothing leaks into the pool.
   */
  function idleTimeoutFactory(ms: number, holders: EntityManager[] = []): () => EntityManager {
    return () =>
      ({
        fork: () => {
          const em = h.em().fork();
          const begin = em.begin.bind(em);
          em.begin = (async (...args: Parameters<EntityManager['begin']>) => {
            await begin(...args);
            await em.execute(`set local idle_in_transaction_session_timeout = '${ms}ms'`);
            holders.push(em);
          }) as EntityManager['begin'];
          return em;
        },
      }) as unknown as EntityManager;
  }

  /** The backend holding the pass lock in this run's database, if any. */
  async function holderPid(): Promise<number | undefined> {
    const [row] = await sql<{ pid: number }>(
      `select l."pid" from pg_locks l
        where l."locktype" = 'advisory' and l."granted" and l."objsubid" = 1
          and l."database" = (select "oid" from pg_database where "datname" = current_database())
          and ((l."classid"::bigint << 32) | l."objid"::bigint) = hashtextextended(?, 0)`,
      [WEBSITE_RULE_PASS_LOCK_KEY],
    );
    return row?.pid;
  }

  async function attach(definition: unknown, channelIds: string[]): Promise<string> {
    const rule = await call(h, 'POST', '/product-rules', { payload: { name: `Fence ${Date.now()}-${Math.random()}`, definition } });
    expect(rule.status, JSON.stringify(rule.body)).toBe(201);
    const preview = await call(h, 'POST', '/website-rules/previews', { payload: { kind: 'attach', productRuleId: rule.body.data.id, salesChannelIds: channelIds } });
    await websiteRules(h).runPreview(preview.body.data.previewId);
    const confirmed = await call(h, 'POST', `/website-rules/previews/${preview.body.data.previewId}/confirm`, { cookies: ADMIN });
    expect(confirmed.status, JSON.stringify(confirmed.body)).toBe(202);
    await websiteRules(h).applyPreview(preview.body.data.previewId);
    return rule.body.data.id as string;
  }

  /** Confirm an attach preview without applying it: its snapshot rows wait for the apply job. */
  async function confirmedAttach(definition: unknown, channelIds: string[]): Promise<string> {
    const rule = await call(h, 'POST', '/product-rules', { payload: { name: `Fence ${Date.now()}-${Math.random()}`, definition } });
    expect(rule.status, JSON.stringify(rule.body)).toBe(201);
    const preview = await call(h, 'POST', '/website-rules/previews', { payload: { kind: 'attach', productRuleId: rule.body.data.id, salesChannelIds: channelIds } });
    await websiteRules(h).runPreview(preview.body.data.previewId);
    const confirmed = await call(h, 'POST', `/website-rules/previews/${preview.body.data.previewId}/confirm`, { cookies: ADMIN });
    expect(confirmed.status, JSON.stringify(confirmed.body)).toBe(202);
    return preview.body.data.previewId as string;
  }

  async function mark(productId: string): Promise<void> {
    await sql(
      `insert into "website_rule_stale_products" ("product_id", "marked_at") values (?, clock_timestamp())
       on conflict ("product_id") do update set "marked_at" = excluded."marked_at"`,
      [productId],
    );
  }
  async function marks(productId: string): Promise<number> {
    const [row] = await sql<{ n: number }>(`select count(*)::int as n from "website_rule_stale_products" where "product_id" = ?`, [productId]);
    return row!.n;
  }
  const paint = (productId: string, color: string) =>
    sql(`update "products" set "attribute_values" = jsonb_build_object('color', ?::text) where "id" = ?`, [color, productId]);

  /**
   * A fence that stops before the real one: the pass has computed its diff and opened its first
   * membership batch, and has not read the epoch yet. `reached` resolves there; `resume` lets it on.
   */
  function pausedFence(fence: WebsiteRulePassFence): { fence: WebsiteRulePassFence; reached: Promise<void>; resume: () => void } {
    let reach!: () => void;
    const reached = new Promise<void>((resolve) => (reach = resolve));
    let resume!: () => void;
    const resumed = new Promise<void>((resolve) => (resume = resolve));
    return {
      reached,
      resume,
      fence: {
        async assertCurrent(tx) {
          reach();
          await resumed;
          await fence.assertCurrent(tx);
        },
      },
    };
  }

  /** End the pass lock's holder backend, and wait until its lock is gone. */
  async function terminateHolder(): Promise<void> {
    const pid = await holderPid();
    expect(pid, 'no backend holds the website rule pass lock').toBeDefined();
    await sql(`select pg_terminate_backend(?::int, 5000)`, [pid]);
    for (let i = 0; i < 250 && (await holderPid()) !== undefined; i += 1) await sleep(20);
    expect(await holderPid()).toBeUndefined();
  }

  const steady: PresenceEpochs = {
    presenceEpoch: async () => '0',
    reconciledEpoch: async () => '0',
    markReconciled: async () => undefined,
    bumpPresenceEpoch: async () => undefined,
  };

  beforeAll(async () => {
    h = await setupBackendServer();
    await clearWebsiteRules(h);
  }, 5 * 60_000);

  afterAll(async () => {
    await clearWebsiteRules(h);
    await teardownBackendServer(h);
  });

  it('the epoch row is seeded and survives the website-rule clean-up (R9-N4: a missing row fails every pass closed)', async () => {
    const before = await epoch();
    expect(before).toMatch(/^\d+$/);
    await clearWebsiteRules(h);
    expect(await epoch()).toBe(before);
  });

  it('every pass that takes the lock bumps the epoch once, after the lock; a refused one does not', async () => {
    const log = quietLog();
    const first = createWebsiteRulePassLock(() => h.em(), log);
    const second = createWebsiteRulePassLock(() => h.em(), log);
    const before = await epoch();
    const outcome = await first.exclusive(async () => {
      const inside = await epoch();
      const refused = await second.exclusive(async () => 'second');
      return { inside, refused };
    });
    expect(outcome).toEqual({ ran: true, value: { inside: plus(before, 1), refused: { ran: false } } });
    expect(await epoch()).toBe(plus(before, 1));
  });

  it('the holder outlives an idle-transaction timeout: its own timeouts are off, a second lock at 700 ms is refused, it ends cleanly', async () => {
    const holders: EntityManager[] = [];
    const log = quietLog();
    const first = createWebsiteRulePassLock(idleTimeoutFactory(300, holders), log);
    const second = createWebsiteRulePassLock(idleTimeoutFactory(300), log);
    let setting: string | undefined;
    let applicationName: string | undefined;
    let secondAt700: unknown;
    const outcome = await first.exclusive(async () => {
      const [row] = await holders[0]!.execute<Array<{ idle: string; app: string }>>(
        `select current_setting('idle_in_transaction_session_timeout') as "idle", current_setting('application_name') as "app"`,
      );
      setting = row!.idle;
      applicationName = row!.app;
      await sleep(700);
      secondAt700 = await second.exclusive(async () => 'second');
      await sleep(300);
      return 'first';
    });
    expect(setting).toBe('0');
    expect(applicationName).toBe('product_visibility_rules:website-rule-pass');
    expect(secondAt700).toEqual({ ran: false });
    expect(outcome).toEqual({ ran: true, value: 'first' });
    expect(log.warn).not.toHaveBeenCalled();
    // Transaction-local: the pooled connection keeps its own setting once the holder has ended.
    const [after] = await sql<{ app: string }>(`select current_setting('application_name') as "app"`);
    expect(after!.app).not.toBe('product_visibility_rules:website-rule-pass');
  });

  it('a bump waits for a membership batch in flight (a transaction holding the epoch row for share)', async () => {
    const log = quietLog();
    const lock = createWebsiteRulePassLock(() => h.em(), log);
    const before = await epoch();
    const batch = h.em().fork();
    await batch.begin();
    let ended = false;
    try {
      await batch.execute(`select "epoch" from "website_rule_pass_epochs" where "id" = 1 for share`);
      let entered = false;
      const pass = lock.exclusive(async () => {
        entered = true;
        return epoch();
      });
      pass.catch(() => undefined);
      let waiting = false;
      for (let i = 0; i < 250 && !waiting; i += 1) {
        const [row] = await sql<{ n: number }>(
          `select count(*)::int as n from pg_stat_activity
            where datname = current_database() and pid <> pg_backend_pid()
              and wait_event_type = 'Lock' and query like '%update "website_rule_pass_epochs"%'`,
        );
        waiting = row!.n > 0;
        if (!waiting) await sleep(20);
      }
      expect(waiting, 'the next pass’s bump never waited on the batch in flight').toBe(true);
      expect(entered).toBe(false);
      await batch.commit();
      ended = true;
      expect(await pass).toEqual({ ran: true, value: plus(before, 1) });
    } finally {
      if (!ended) await batch.rollback();
    }
  });

  describe('a lost holder (US4-15)', () => {
    it('an evaluation whose holder was ended writes nothing once a newer pass took over; its marks stay for a later pass', async () => {
      await clearWebsiteRules(h);
      const channel = await createChannel(h, 'wf-lost-eval');
      const kept = await createProduct(h, { color: 'red' });
      await attach(RED, [channel]);
      expect(await isMember(h, channel, kept)).toBe(true);
      const admitted = await createProduct(h, { color: 'red' }); // not marked: only a reconcile admits it
      // Pass A reads `kept` as blue and computes a leave.
      await paint(kept, 'blue');
      await mark(kept);

      const service = websiteRulesFenced(h);
      const log = quietLog();
      const lockA = createWebsiteRulePassLock(() => h.em(), log);
      let paused: ReturnType<typeof pausedFence> | undefined;
      let ready!: () => void;
      const fenceHandedOut = new Promise<void>((resolve) => (ready = resolve));
      const passA = lockA.exclusive((fence) => {
        paused = pausedFence(fence);
        ready();
        return service.evaluateMarked(paused.fence);
      });
      passA.catch(() => undefined);
      await fenceHandedOut;
      await paused!.reached;
      const epochA = await epoch();

      // A's holder is lost; `kept` turns red again and pass B takes over, bumps, and writes.
      await terminateHolder();
      await paint(kept, 'red');
      const lockB = createWebsiteRulePassLock(() => h.em(), log);
      const passB = await lockB.exclusive((fence) => service.reconcileAll(fence));
      expect(passB.ran).toBe(true);
      expect(await epoch()).toBe(plus(epochA, 1));
      const membersB = await channelMembers(h, channel);
      expect(membersB).toEqual(expect.arrayContaining([kept, admitted]));

      // A reaches its batch: fenced, nothing of it written, its mark still there.
      const recorder = recordMembershipEvents(h);
      paused!.resume();
      const err = await passA.then(
        () => undefined,
        (e: unknown) => e,
      );
      recorder.stop();
      expect(err).toBeInstanceOf(WebsiteRulePassFencedError);
      expect((err as WebsiteRulePassFencedError).passEpoch).toBe(epochA);
      expect((err as WebsiteRulePassFencedError).foundEpoch).toBe(plus(epochA, 1));
      expect(recorder.events).toEqual([]);
      expect(await channelMembers(h, channel)).toEqual(membersB);
      expect(await marks(kept)).toBe(1);

      // A later pass evaluates the mark against what stands now, and clears it.
      const lockC = createWebsiteRulePassLock(() => h.em(), log);
      expect(await lockC.exclusive((fence) => service.evaluateMarked(fence))).toEqual({ ran: true, value: { evaluated: 1, changed: 0 } });
      expect(await marks(kept)).toBe(0);
      expect(await channelMembers(h, channel)).toEqual(membersB);
    });

    it('a snapshot apply whose holder was ended writes nothing once a newer pass took over; a later pass applies it', async () => {
      await clearWebsiteRules(h);
      const channel = await createChannel(h, 'wf-lost-apply');
      const product = await createProduct(h, { color: 'red' });
      const previewId = await confirmedAttach(RED, [channel]);
      // Red products of earlier cases join too; this case follows its own.
      const snapshot = await previewChanges(h, previewId);
      expect(snapshot).toContain(`${channel}:${product}:join`);

      const service = websiteRulesFenced(h);
      const log = quietLog();
      const lockA = createWebsiteRulePassLock(() => h.em(), log);
      let paused: ReturnType<typeof pausedFence> | undefined;
      let ready!: () => void;
      const fenceHandedOut = new Promise<void>((resolve) => (ready = resolve));
      const passA = lockA.exclusive((fence) => {
        paused = pausedFence(fence);
        ready();
        return service.applyPreview(previewId, paused.fence);
      });
      passA.catch(() => undefined);
      await fenceHandedOut;
      await paused!.reached;

      await terminateHolder();
      // Pass B takes over (an evaluation with nothing marked: it bumps and writes nothing).
      const lockB = createWebsiteRulePassLock(() => h.em(), log);
      expect(await lockB.exclusive((fence) => service.evaluateMarked(fence))).toEqual({ ran: true, value: { evaluated: 0, changed: 0 } });

      paused!.resume();
      await expect(passA).rejects.toBeInstanceOf(WebsiteRulePassFencedError);
      expect(await isMember(h, channel, product)).toBe(false);
      // Processed rows go only with a committed batch: the snapshot is still whole.
      expect(await previewChanges(h, previewId)).toEqual(snapshot);

      const lockC = createWebsiteRulePassLock(() => h.em(), log);
      expect(await lockC.exclusive((fence) => service.applyPreview(previewId, fence))).toEqual({ ran: true, value: { applied: snapshot.length } });
      expect(await isMember(h, channel, product)).toBe(true);
      expect(await previewChanges(h, previewId)).toEqual([]);
    });
  });

  it('US4-14: a pass longer than the idle-transaction timeout and a second worker’s pass — the second writes nothing until the first ended; the newer evaluation stands', async () => {
    await clearWebsiteRules(h);
    const channel = await createChannel(h, 'wf-us4-14');
    const product = await createProduct(h, { color: 'red' });
    await attach(RED, [channel]);
    expect(await isMember(h, channel, product)).toBe(true);
    const othersBefore = (await channelMembers(h, channel)).filter((id) => id !== product);

    const service = websiteRulesFenced(h);
    const log = quietLog();
    const firstLock = createWebsiteRulePassLock(idleTimeoutFactory(300), log);
    const secondLock = createWebsiteRulePassLock(idleTimeoutFactory(300), log);
    let entered!: () => void;
    const inside = new Promise<void>((resolve) => (entered = resolve));
    let release!: () => void;
    const released = new Promise<void>((resolve) => (release = resolve));
    // The first worker's pass idles past the timeout before it evaluates, and does not evaluate
    // before the second worker's poll has been checked.
    const slow = {
      runPreview: (id: string) => service.runPreview(id),
      applyPreview: (id: string, fence: WebsiteRulePassFence) => service.applyPreview(id, fence),
      reconcileAll: (fence: WebsiteRulePassFence) => service.reconcileAll(fence),
      evaluateMarked: async (fence: WebsiteRulePassFence) => {
        entered();
        await Promise.all([sleep(1_000), released]);
        return service.evaluateMarked(fence);
      },
    };
    const first = runWebsiteRuleJob(WR_EVALUATE_JOB, {}, slow, log, steady, firstLock);
    first.catch(() => undefined);
    await inside;
    await sleep(700);

    // Meanwhile the product stops meeting the rule and is marked; the second worker polls.
    await paint(product, 'blue');
    await mark(product);
    const recorder = recordMembershipEvents(h);
    try {
      expect(await runWebsiteRuleJob(WR_EVALUATE_JOB, {}, service, log, steady, secondLock)).toBe('skipped');
      expect(recorder.events).toEqual([]);
      expect(await isMember(h, channel, product)).toBe(true);
    } finally {
      release();
    }

    expect(await first).toBe('ran');
    recorder.stop();
    // The first pass read the mark after the change: the product left, once, by the first pass.
    expect(recorder.events).toEqual([{ channelId: channel, entityId: product, op: 'remove' }]);
    // The second worker's next poll runs, and moves nothing: the membership is the newer evaluation's.
    expect(await runWebsiteRuleJob(WR_EVALUATE_JOB, {}, service, log, steady, secondLock)).toBe('ran');
    expect(await channelMembers(h, channel)).toEqual(othersBefore);
    expect(log.warn).not.toHaveBeenCalled();
  });

  /**
   * Spec 202 T169 (review round 1 addendum 3) — each job, through the worker's own entry, on a pass a
   * newer pass took over: the lock is held and the epoch bumped, then (standing for a newer pass that
   * got the lock after this one's holder lapsed) the epoch moves again before the first batch. The
   * pass writes no membership, keeps its work for a later pass, and says so in one `warn` line naming
   * the job and both epochs.
   */
  describe('a pass whose epoch a newer pass bumped writes nothing (T169)', () => {
    /** The real lock, with the epoch moved on after it handed out its fence. */
    function overtakenLock(log: PlatformLogger): WebsiteRulePassLock {
      const real = createWebsiteRulePassLock(() => h.em(), log);
      return {
        exclusive: (work) =>
          real.exclusive(async (fence) => {
            await sql(`update "website_rule_pass_epochs" set "epoch" = "epoch" + 1 where "id" = 1`);
            return work(fence);
          }),
      };
    }

    function expectOneFencedWarn(log: ReturnType<typeof quietLog>, job: string, before: string | undefined): void {
      expect(log.warn).toHaveBeenCalledOnce();
      expect(log.warn).toHaveBeenCalledWith(
        expect.objectContaining({ job, passEpoch: plus(before, 1), foundEpoch: plus(before, 2) }),
        expect.stringContaining('newer website rule pass'),
      );
    }

    it('apply: deferred; the snapshot is whole and nothing joined; a later pass applies it', async () => {
      await clearWebsiteRules(h);
      const channel = await createChannel(h, 'wf-t169-apply');
      const product = await createProduct(h, { color: 'red' });
      const previewId = await confirmedAttach(RED, [channel]);
      const snapshot = await previewChanges(h, previewId);
      expect(snapshot).toContain(`${channel}:${product}:join`);
      const service = websiteRulesFenced(h);
      const log = quietLog();
      const before = await epoch();
      const recorder = recordMembershipEvents(h);
      const outcome = await runWebsiteRuleJob(WR_APPLY_JOB, { previewId }, service, log, steady, overtakenLock(log));
      recorder.stop();
      expect(outcome).toBe('deferred');
      expect(recorder.events).toEqual([]);
      expect(await isMember(h, channel, product)).toBe(false);
      expect(await previewChanges(h, previewId)).toEqual(snapshot);
      expectOneFencedWarn(log, WR_APPLY_JOB, before);

      const later = createWebsiteRulePassLock(() => h.em(), quietLog());
      expect(await runWebsiteRuleJob(WR_APPLY_JOB, { previewId }, service, quietLog(), steady, later)).toBe('ran');
      expect(await isMember(h, channel, product)).toBe(true);
    });

    it('evaluate: skipped; the mark stays and the membership is unchanged; a later poll evaluates it', async () => {
      await clearWebsiteRules(h);
      const channel = await createChannel(h, 'wf-t169-eval');
      const product = await createProduct(h, { color: 'red' });
      await attach(RED, [channel]);
      expect(await isMember(h, channel, product)).toBe(true);
      await paint(product, 'blue');
      await mark(product);
      const service = websiteRulesFenced(h);
      const log = quietLog();
      const before = await epoch();
      const recorder = recordMembershipEvents(h);
      const outcome = await runWebsiteRuleJob(WR_EVALUATE_JOB, {}, service, log, steady, overtakenLock(log));
      recorder.stop();
      expect(outcome).toBe('skipped');
      expect(recorder.events).toEqual([]);
      expect(await isMember(h, channel, product)).toBe(true);
      expect(await marks(product)).toBe(1);
      expectOneFencedWarn(log, WR_EVALUATE_JOB, before);

      const later = createWebsiteRulePassLock(() => h.em(), quietLog());
      expect(await runWebsiteRuleJob(WR_EVALUATE_JOB, {}, service, quietLog(), steady, later)).toBe('ran');
      expect(await isMember(h, channel, product)).toBe(false);
      expect(await marks(product)).toBe(0);
    });

    it('reconcile: deferred; the product it would admit is not admitted; a later pass admits it', async () => {
      await clearWebsiteRules(h);
      const channel = await createChannel(h, 'wf-t169-reconcile');
      await attach(RED, [channel]);
      const admitted = await createProduct(h, { color: 'red' }); // not marked: only a reconcile admits it
      expect(await isMember(h, channel, admitted)).toBe(false);
      const service = websiteRulesFenced(h);
      const log = quietLog();
      const before = await epoch();
      const recorder = recordMembershipEvents(h);
      const outcome = await runWebsiteRuleJob(WR_RECONCILE_JOB, {}, service, log, steady, overtakenLock(log));
      recorder.stop();
      expect(outcome).toBe('deferred');
      expect(recorder.events).toEqual([]);
      expect(await isMember(h, channel, admitted)).toBe(false);
      expectOneFencedWarn(log, WR_RECONCILE_JOB, before);

      const later = createWebsiteRulePassLock(() => h.em(), quietLog());
      expect(await runWebsiteRuleJob(WR_RECONCILE_JOB, {}, service, quietLog(), steady, later)).toBe('ran');
      expect(await isMember(h, channel, admitted)).toBe(true);
    });
  });
});
