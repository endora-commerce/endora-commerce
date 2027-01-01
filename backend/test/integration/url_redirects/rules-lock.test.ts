import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SalesChannel } from '@endora-commerce/platform/kernel';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { rulesLockHarness, type RulesLockHarness } from './helpers.js';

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
 * - T082 ruling: a writer that cannot take the lock within its lock timeout — a single save while
 *   an import holds it — answers `409 URL_REDIRECT_BULK_CHANGE_IN_PROGRESS`.
 *
 * The holder and the polling are `./helpers.ts`'.
 */

const ADMIN = { b2b_session: 'stub-admin-session' };
const BASE = '/api/v1/admin/url-redirects';
const SETTING = 'url_redirects.case_sensitive';

describe('url_redirects writes wait for url_redirects:rules and re-check what was committed', () => {
  let h: BackendServerHandle;
  let channelId: string;
  let channelCode: string;
  let whileHeld: RulesLockHarness['whileHeld'];
  let heldThroughout: RulesLockHarness['heldThroughout'];

  beforeAll(async () => {
    h = await setupBackendServer();
    ({ whileHeld, heldThroughout } = rulesLockHarness(h));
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
  /**
   * T082 ruling: the import takes `url_redirects:rules` alone and holds it for its whole apply, so a
   * single save meeting it waits no longer than its lock timeout and is then refused with a code of
   * its own — retryable, never a generic failure. The holder stands for the import.
   */
  it('refuses a single save with 409 URL_REDIRECT_BULK_CHANGE_IN_PROGRESS while the rules lock stays held (T082)', async () => {
    const p = randomUUID().slice(0, 8);
    const save = await heldThroughout(() => create(`/busy-${p}`, `/busy-target-${p}`), 15_000);
    expect(save, 'the save was still waiting for url_redirects:rules after 15 s').not.toBe('still waiting');
    const res = save as Awaited<ReturnType<typeof create>>;
    try {
      expect(res.statusCode, res.body).toBe(409);
      expect((res.json() as { error: { code: string } }).error.code).toBe('URL_REDIRECT_BULK_CHANGE_IN_PROGRESS');
    } finally {
      if (res.statusCode === 201) await h.app.inject({ method: 'DELETE', url: `${BASE}/rules/${idOf(res)}`, cookies: ADMIN });
    }
    const listed = await h.app.inject({ method: 'GET', url: `${BASE}/rules?q=${encodeURIComponent(`busy-${p}`)}`, cookies: ADMIN });
    expect(listed.statusCode, listed.body).toBe(200);
    expect((listed.json() as { data: unknown[] }).data).toEqual([]);
  });
});
