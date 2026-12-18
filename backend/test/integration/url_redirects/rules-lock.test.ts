import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import type { PoolClient } from 'pg';
import { SalesChannel } from '@endora-commerce/platform/kernel';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';

/**
 * `specs/213-url-redirects/` — the interleavings `url_redirects:rules` exists for, driven rather
 * than raced. Each test holds the lock in an open transaction on a second connection, makes there
 * the change a concurrent write would make, waits until the write under test is seen waiting for
 * the lock in `pg_locks` — a backend of this app's own pool, not any session of the database — and
 * only then commits. The write under test must re-check on what was
 * committed, never on what it read before it waited.
 *
 * - T130 (review N1): a create of Y committed while C's delete waits still refuses the delete.
 * - T136 (review N6): turning `case_sensitive` off waits for a rule write and then sees its rule.
 * - Review of #2726, finding 3: a rule save that waited for a settings write turning
 *   `case_sensitive` off reads the committed value, though the settings cache still holds `true`.
 *
 * The lock key is the one `UR/src/backend/services/natural-key.ts` (`lockRules`) takes.
 */

const ADMIN = { b2b_session: 'stub-admin-session' };
const BASE = '/api/v1/admin/url-redirects';
const SETTING = 'url_redirects.case_sensitive';
const RULES_LOCK_KEY = 'url_redirects:rules';
const LOCK_SQL = 'select pg_advisory_xact_lock(hashtextextended(?, 0))';

describe('url_redirects writes wait for url_redirects:rules and re-check what was committed', () => {
  let h: BackendServerHandle;
  let channelId: string;
  let channelCode: string;

  beforeAll(async () => {
    h = await setupBackendServer();
    // Not the default channel, whose setting another suite toggles.
    const channels = await h.em().find(SalesChannel, { systemDefault: false }, { orderBy: { code: 'asc' } });
    const channel = channels[0] ?? (await h.em().findOneOrFail(SalesChannel, { systemDefault: true }));
    channelId = channel.id;
    channelCode = channel.code;
    await resetSetting();
  });

  afterAll(async () => {
    await resetSetting();
    await teardownBackendServer(h);
  });

  /** Through the API, so the settings cache is dropped too. */
  async function resetSetting(): Promise<void> {
    await h.app.inject({ method: 'DELETE', url: `/api/v1/admin/settings/${SETTING}/values?salesChannelCodes=${channelCode}`, cookies: ADMIN });
  }

  const setCaseSensitive = (value: boolean) =>
    h.app.inject({
      method: 'PUT',
      url: `/api/v1/admin/settings/${SETTING}/value`,
      cookies: ADMIN,
      payload: { scope: 'subset', salesChannelCodes: [channelCode], value },
    });

  const create = (source: string, target: string, extra: Record<string, unknown> = {}) =>
    h.app.inject({
      method: 'POST',
      url: `${BASE}/rules`,
      cookies: ADMIN,
      payload: { salesChannelId: channelId, languageCode: null, matchType: 'exact', source, target: { kind: 'path', path: target }, ...extra },
    });

  const idOf = (res: { json(): unknown }) => (res.json() as { data: { id: string } }).data.id;

  /**
   * Records the backend of every connection this app's own pool hands out from now on — the write
   * under test's among them. A session of another suite waiting on the same lock is not one of
   * them (review of #2726 delta, D2).
   */
  async function trackAppBackends(): Promise<{ pids: ReadonlySet<number>; stop(): void }> {
    const pool = await h.em().getConnection().getNativeClient();
    const pids = new Set<number>();
    // `processID` is the server process the client is connected to, as `pg_backend_pid()` answers it.
    const onAcquire = (client: PoolClient) => {
      const pid = (client as PoolClient & { processID?: number | null }).processID;
      if (typeof pid === 'number') pids.add(pid);
    };
    pool.on('acquire', onAcquire);
    return { pids, stop: () => void pool.off('acquire', onAcquire) };
  }

  /** How many of `pids` wait for `url_redirects:rules` in this database. */
  async function waitingForRulesLock(pids: ReadonlySet<number>): Promise<number> {
    if (pids.size === 0) return 0;
    const list = [...pids];
    const rows = await h
      .em()
      .fork()
      .getConnection()
      .execute<Array<{ n: number }>>(
        `select count(*)::int as n from pg_locks l
          where l.locktype = 'advisory' and not l.granted and l.objsubid = 1
            and l.database = (select oid from pg_database where datname = current_database())
            and ((l.classid::bigint << 32) | l.objid::bigint) = hashtextextended(?, 0)
            and l.pid in (${list.map(() => '?').join(', ')})`,
        [RULES_LOCK_KEY, ...list],
      );
    return rows[0]!.n;
  }

  /** Polls until one of this app's backends waits for the lock or `pending` settles; answers whether one waited. */
  async function waitsForLock(pending: Promise<unknown>, pids: ReadonlySet<number>): Promise<boolean> {
    let settled = false;
    void pending.then(
      () => (settled = true),
      () => (settled = true),
    );
    for (let i = 0; i < 200 && !settled; i += 1) {
      if ((await waitingForRulesLock(pids)) > 0) return !settled;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    return false;
  }

  /**
   * Holds the lock on a second connection in an open transaction, runs `change` there, and commits
   * once `write()` is seen waiting for the lock. Answers the write's response.
   */
  async function whileHeld<T>(change: (holder: EntityManager) => Promise<void>, write: () => Promise<T>): Promise<T> {
    const holder = h.em().fork();
    await holder.begin();
    let pending: Promise<T> | undefined;
    try {
      await holder.execute(LOCK_SQL, [RULES_LOCK_KEY]);
      await change(holder);
      const app = await trackAppBackends();
      try {
        pending = write();
        expect(await waitsForLock(pending, app.pids), 'the write did not wait for url_redirects:rules').toBe(true);
      } finally {
        app.stop();
      }
      await holder.commit();
    } catch (error) {
      await holder.rollback().catch(() => undefined);
      if (pending !== undefined) await pending.catch(() => undefined);
      throw error;
    }
    return pending;
  }

  it('refuses a delete when a rule closing a loop is committed while it waits (T130, review N1)', async () => {
    const p = randomUUID().slice(0, 8);
    // X exact /a → /b and C exact /b → /c in force — a chain, so switched on underneath the API —
    // and Y prefix /b → /a stored off.
    const x = await create(`/la-${p}`, `/lb-${p}`, { enabled: false });
    expect(x.statusCode, x.body).toBe(201);
    const c = await create(`/lb-${p}`, `/lc-${p}`, { enabled: false });
    expect(c.statusCode, c.body).toBe(201);
    const y = await create(`/lb-${p}`, `/la-${p}`, { matchType: 'prefix', enabled: false });
    expect(y.statusCode, y.body).toBe(201);
    await h.em().getConnection().execute('update url_redirect_rules set enabled = true where id in (?, ?)', [idOf(x), idOf(c)]);

    // Before Y is on, deleting C is safe: the check before the Command passes.
    const res = await whileHeld(
      async (holder) => {
        await holder.execute('update url_redirect_rules set enabled = true where id = ?', [idOf(y)]);
      },
      () => h.app.inject({ method: 'DELETE', url: `${BASE}/rules/${idOf(c)}`, cookies: ADMIN }),
    );

    expect(res.statusCode, res.body).toBe(409);
    expect((res.json() as { error: { code: string; details: { ruleIds: string[] } } }).error).toMatchObject({ code: 'URL_REDIRECT_LOOP' });
    const stored = await h.app.inject({ method: 'GET', url: `${BASE}/rules/${idOf(c)}`, cookies: ADMIN });
    expect(stored.statusCode).toBe(200);
    expect((stored.json() as { data: { enabled: boolean } }).data.enabled).toBe(true);
  });

  it('turning case sensitivity off waits for a rule write and sees its case variant (T136, review N6)', async () => {
    const p = randomUUID().slice(0, 8);
    const on = await setCaseSensitive(true);
    expect(on.statusCode, on.body).toBe(200);
    try {
      const upper = await create(`/Lock-${p}`, `/upper-${p}`);
      expect(upper.statusCode, upper.body).toBe(201);
      const lower = await create(`/lock-${p}`, `/lower-${p}`, { enabled: false });
      expect(lower.statusCode, lower.body).toBe(201);

      const off = await whileHeld(
        async (holder) => {
          await holder.execute('update url_redirect_rules set enabled = true where id = ?', [idOf(lower)]);
        },
        () => setCaseSensitive(false),
      );

      expect(off.statusCode, off.body).toBe(422);
      expect((off.json() as { error: { code: string } }).error.code).toBe('URL_REDIRECT_CASE_VARIANTS_EXIST');
      for (const res of [upper, lower]) await h.app.inject({ method: 'DELETE', url: `${BASE}/rules/${idOf(res)}`, cookies: ADMIN });
    } finally {
      await resetSetting();
    }
  });

  it('a rule save that waited for case sensitivity to be turned off reads the committed value (review of #2726, finding 3)', async () => {
    const p = randomUUID().slice(0, 8);
    const on = await setCaseSensitive(true);
    expect(on.statusCode, on.body).toBe(200);
    try {
      // Saved while case counts; the save also leaves `true` in the settings cache.
      const upper = await create(`/Wait-${p}`, `/upper-${p}`);
      expect(upper.statusCode, upper.body).toBe(201);

      // The holder stands for the settings write: the value changed under the lock, the cache not yet dropped.
      const save = await whileHeld(
        async (holder) => {
          await holder.execute(
            `update setting_values set value = 'false'::jsonb
              where sales_channel_id = ? and setting_id = (select id from settings where code = ?)`,
            [channelId, SETTING],
          );
        },
        () => create(`/wait-${p}`, `/lower-${p}`),
      );

      expect(save.statusCode, save.body).toBe(422);
      expect((save.json() as { error: { code: string } }).error.code).toBe('URL_REDIRECT_SOURCE_CASE_VARIANT');
      await h.app.inject({ method: 'DELETE', url: `${BASE}/rules/${idOf(upper)}`, cookies: ADMIN });
    } finally {
      await resetSetting();
    }
  });
});
