import { createHash, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SalesChannel } from '@endora-commerce/platform/kernel';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { rulesLockHarness, type RulesLockHarness } from './helpers.js';

/**
 * `specs/213-url-redirects/` owner ruling OD-2 with research R-22 §3 step 1: the unique index is on
 * the case-preserved natural key, so it cannot see `/Foo` and `/foo` collide on a channel that
 * ignores case. Two such creates racing each other both pass the service's pre-check; the
 * per-folded-key advisory lock (`lockNaturalKeys`) taken inside the write transaction, before the
 * re-check, lets exactly one through — whichever arrives first.
 *
 * T082a (T082 ruling): the import and its revert take `url_redirects:rules` alone, never the
 * per-key locks — a file of 50 000 keys would exceed a default `max_locks_per_transaction` — so
 * the import's Command re-checks under that lock what a writer committed after the file was
 * validated: a case variant, the per-channel limits, and on a revert a folded variant of a rule it
 * would restore. Driven, not raced: the lock is held on a second connection, the concurrent
 * write is made there, and the holder commits once the import is seen waiting (`./helpers.ts`).
 */

const ADMIN = { b2b_session: 'stub-admin-session' };
const BASE = '/api/v1/admin/url-redirects';
const SETTING = 'url_redirects.case_sensitive';
const IMPORT = '/api/v1/admin/import/url-redirects';

/** `naturalKeyLockKey` of `UR/src/backend/services/natural-key.ts`, for an exact language-less rule. */
function naturalKeyLockKey(salesChannelId: string, sourcePathFolded: string): string {
  const folded = [salesChannelId, '', 'exact', sourcePathFolded, ''].join('\n');
  return createHash('sha256').update(`url_redirects:nk\n${folded}`, 'utf8').digest().readBigInt64BE(0).toString();
}

describe('url_redirects concurrent case-variant creates (OD-2, R-22 §3 step 1)', () => {
  let h: BackendServerHandle;
  let channelId: string;
  let channelCode: string;
  let whileHeld: RulesLockHarness['whileHeld'];

  beforeAll(async () => {
    h = await setupBackendServer();
    ({ whileHeld } = rulesLockHarness(h));
    // Not the default channel, whose setting another suite toggles; its own setting cleared to the default (off).
    const channels = await h.em().find(SalesChannel, { systemDefault: false }, { orderBy: { code: 'asc' } });
    const channel = channels[0] ?? (await h.em().findOneOrFail(SalesChannel, { systemDefault: true }));
    channelId = channel.id;
    channelCode = channel.code;
    await h.app.inject({ method: 'DELETE', url: `/api/v1/admin/settings/${SETTING}/values?salesChannelCodes=${channel.code}`, cookies: ADMIN });
  });

  afterAll(async () => {
    await h.app.inject({ method: 'DELETE', url: `/api/v1/admin/settings/${SETTING}/values?salesChannelCodes=${channelCode}`, cookies: ADMIN });
    await teardownBackendServer(h);
  });

  const create = (source: string, target: string) =>
    h.app.inject({
      method: 'POST',
      url: `${BASE}/rules`,
      cookies: ADMIN,
      payload: { salesChannelId: channelId, languageCode: null, matchType: 'exact', source, target: { kind: 'path', path: target } },
    });

  async function race(first: string, second: string): Promise<void> {
    const tag = randomUUID().slice(0, 8);
    const results = await Promise.all([create(`${first}-${tag}`, `/one-${tag}`), create(`${second}-${tag}`, `/two-${tag}`)]);
    const statuses = results.map((r) => r.statusCode).sort();
    expect(statuses, results.map((r) => r.body).join('\n')).toEqual([201, 422]);
    const refused = results.find((r) => r.statusCode === 422);
    expect((refused?.json() as { error: { code: string } }).error.code).toBe('URL_REDIRECT_SOURCE_CASE_VARIANT');
  }

  it('lets exactly one of /Race and /race through, the other refused as a case variant', async () => {
    await race('/Race', '/race');
  });

  it('does the same in the other order', async () => {
    await race('/race', '/Race');
  });

  /**
   * `specs/213-url-redirects/` T136 (review N6): a save of `/mix` beside a stored `/Mix` races a
   * write turning case sensitivity off. The settings write runs its validator inside its own
   * transaction, and the validator takes the rules' lock there, so exactly one of the two passes.
   */
  const setCaseSensitive = (value: boolean) =>
    h.app.inject({
      method: 'PUT',
      url: `/api/v1/admin/settings/${SETTING}/value`,
      cookies: ADMIN,
      payload: { scope: 'subset', salesChannelCodes: [channelCode], value },
    });

  it('lets exactly one of a case-variant save and turning case sensitivity off through (T136)', async () => {
    for (let round = 0; round < 4; round++) {
      const tag = randomUUID().slice(0, 8);
      const on = await setCaseSensitive(true);
      expect(on.statusCode, on.body).toBe(200);
      const stored = await create(`/Mix-${tag}`, `/stored-${tag}`);
      expect(stored.statusCode, stored.body).toBe(201);
      const [save, off] = round % 2 === 0
        ? await Promise.all([create(`/mix-${tag}`, `/variant-${tag}`), setCaseSensitive(false)])
        : await Promise.all([setCaseSensitive(false), create(`/mix-${tag}`, `/variant-${tag}`)]).then(([o, s]) => [s, o] as const);
      const outcome = `${save.statusCode} ${off.statusCode}\n${save.body}\n${off.body}`;
      if (save.statusCode === 201) {
        expect(off.statusCode, outcome).toBe(422);
        expect((off.json() as { error: { code: string } }).error.code).toBe('URL_REDIRECT_CASE_VARIANTS_EXIST');
        // Clear the variant so the next round starts from a channel that can be switched.
        const id = (save.json() as { data: { id: string } }).data.id;
        expect((await h.app.inject({ method: 'DELETE', url: `${BASE}/rules/${id}`, cookies: ADMIN })).statusCode).toBe(204);
      } else {
        expect(save.statusCode, outcome).toBe(422);
        expect((save.json() as { error: { code: string } }).error.code).toBe('URL_REDIRECT_SOURCE_CASE_VARIANT');
        expect(off.statusCode, outcome).toBe(200);
      }
    }
  });

  /**
   * Review of #2726, finding 3: `settings` drops its cache only after the write commits, so for a
   * moment — across processes, as long as the drop takes to arrive — the cache still answers the
   * value from before. A rule save holding `url_redirects:rules` must read `case_sensitive` past
   * the cache, on its own transaction. The window is reproduced by changing the stored value
   * underneath the cache.
   */
  it('reads case sensitivity past the cache under the rules\' lock (review of #2726, finding 3)', async () => {
    const tag = randomUUID().slice(0, 8);
    const on = await setCaseSensitive(true);
    expect(on.statusCode, on.body).toBe(200);
    // Saved while case counts; the save also leaves `true` in the cache.
    const stored = await create(`/Stale-${tag}`, `/stored-${tag}`);
    expect(stored.statusCode, stored.body).toBe(201);
    try {
      await h.em().getConnection().execute(
        `update setting_values set value = 'false'::jsonb
          where sales_channel_id = ? and setting_id = (select id from settings where code = ?)`,
        [channelId, SETTING],
      );
      const variant = await create(`/stale-${tag}`, `/variant-${tag}`);
      expect(variant.statusCode, variant.body).toBe(422);
      expect((variant.json() as { error: { code: string } }).error.code).toBe('URL_REDIRECT_SOURCE_CASE_VARIANT');
    } finally {
      // Through the API, so the cache is dropped again; the stored rule leaves with the round.
      const id = (stored.json() as { data: { id: string } }).data.id;
      await h.app.inject({ method: 'DELETE', url: `${BASE}/rules/${id}`, cookies: ADMIN });
      await h.app.inject({ method: 'DELETE', url: `/api/v1/admin/settings/${SETTING}/values?salesChannelCodes=${channelCode}`, cookies: ADMIN });
    }
  });
  // ---------------------------------------------------------------------------------------------
  // T082a — the import's re-checks under `url_redirects:rules`, and no per-key lock
  // ---------------------------------------------------------------------------------------------

  const importFile = (csv: string, query = '') =>
    h.app.inject({ method: 'POST', url: `${IMPORT}${query}`, headers: { 'content-type': 'text/csv' }, cookies: ADMIN, payload: csv });

  const idOf = (res: { json(): unknown }) => (res.json() as { data: { id: string } }).data.id;

  /** The rules whose source is exactly one of `sources`, case preserved. */
  async function storedSources(sources: readonly string[]): Promise<string[]> {
    const rows = await h
      .em()
      .fork()
      .getConnection()
      .execute<Array<{ source_path: string }>>(
        `select source_path from url_redirect_rules where source_path in (${sources.map(() => '?').join(', ')}) order by source_path`,
        [...sources],
      );
    return rows.map((row) => row.source_path);
  }

  it('refuses an import whose case variant was committed after the file was validated (T082a)', async () => {
    const tag = randomUUID().slice(0, 8);
    // Stored off, so the file passes its validation; switched on under the lock, as a save would.
    const lower = await create(`/race-${tag}`, `/lower-${tag}`);
    expect(lower.statusCode, lower.body).toBe(201);
    await h.em().getConnection().execute('update url_redirect_rules set enabled = false where id = ?', [idOf(lower)]);
    try {
      const applied = await whileHeld(
        async (holder) => {
          await holder.execute('update url_redirect_rules set enabled = true where id = ?', [idOf(lower)]);
        },
        () => importFile(`channel,source,target_type,target\n${channelCode},/Race-${tag},path,/upper-${tag}\n`, `?fileName=race-${tag}.csv`),
      );
      expect(applied.statusCode, applied.body).toBe(422);
      expect((applied.json() as { error: { code: string } }).error.code).toBe('URL_REDIRECT_SOURCE_CASE_VARIANT');
      expect(await storedSources([`/Race-${tag}`, `/race-${tag}`])).toEqual([`/race-${tag}`]);
    } finally {
      await h.app.inject({ method: 'DELETE', url: `${BASE}/rules/${idOf(lower)}`, cookies: ADMIN });
    }
  });

  it('refuses an import that a rule committed after the file was validated takes over the channel limit (T082a)', async () => {
    const tag = randomUUID().slice(0, 8);
    const connection = h.em().getConnection();
    const counted = await connection.execute<Array<{ n: number }>>(
      `select count(*)::int as n from url_redirect_rules where (sales_channel_id = ? or sales_channel_id is null) and match_type <> 'exact'`,
      [channelId],
    );
    // One pattern short of the limit when the file is validated; at it once the holder commits.
    const fill = 999 - counted[0]!.n;
    expect(fill, 'the channel already holds the most pattern rules this test can start from').toBeGreaterThanOrEqual(0);
    const insertPatterns = (em: { execute(sql: string, params: unknown[]): Promise<unknown> }, prefix: string, count: number) =>
      em.execute(
        `insert into url_redirect_rules (id, sales_channel_id, language_code, match_type, source_path, source_path_folded,
           source_query_key, source_display, query_handling, applies, status_code, target_kind, keep_remainder, enabled,
           origin, natural_key_hash, version, created_at, updated_at)
         select gen_random_uuid(), ?::uuid, null, 'prefix', s.p, lower(s.p), '', s.p, 'ignore', 'always', 410, 'none', false, false,
           'manual', encode(sha256(convert_to(?::text || chr(10) || '' || chr(10) || 'prefix' || chr(10) || s.p || chr(10) || '', 'UTF8')), 'hex'),
           1, now(), now()
           from (select ? || g::text as p from generate_series(1, ?::int) g) s`,
        [channelId, channelId, prefix, count],
      );
    try {
      if (fill > 0) await insertPatterns(connection, `/fill-${tag}/`, fill);
      const applied = await whileHeld(
        async (holder) => {
          await insertPatterns(holder, `/late-${tag}/`, 1);
        },
        () => importFile(`channel,match,source,target_type,target\n${channelCode},prefix,/limit-${tag},path,/limit-target-${tag}\n`, `?fileName=limit-${tag}.csv`),
      );
      expect(applied.statusCode, applied.body).toBe(422);
      expect((applied.json() as { error: { code: string; details: { limit: string } } }).error).toMatchObject({
        code: 'URL_REDIRECT_LIMIT_REACHED',
        details: { limit: 'patterns' },
      });
      expect(await storedSources([`/limit-${tag}`])).toEqual([]);
    } finally {
      await connection.execute(`delete from url_redirect_rules where source_path like ? or source_path like ?`, [`/fill-${tag}/%`, `/late-${tag}/%`]);
    }
  });

  it('refuses a single save that a rule committed while it waited for url_redirects:rules takes over the channel limit (T082a)', async () => {
    const tag = randomUUID().slice(0, 8);
    const connection = h.em().getConnection();
    const counted = await connection.execute<Array<{ n: number }>>(
      `select count(*)::int as n from url_redirect_rules where (sales_channel_id = ? or sales_channel_id is null) and match_type <> 'exact'`,
      [channelId],
    );
    // One pattern short of the limit when the save is validated; at it once the holder commits.
    const fill = 999 - counted[0]!.n;
    expect(fill, 'the channel already holds the most pattern rules this test can start from').toBeGreaterThanOrEqual(0);
    const insertPatterns = (em: { execute(sql: string, params: unknown[]): Promise<unknown> }, prefix: string, count: number) =>
      em.execute(
        `insert into url_redirect_rules (id, sales_channel_id, language_code, match_type, source_path, source_path_folded,
           source_query_key, source_display, query_handling, applies, status_code, target_kind, keep_remainder, enabled,
           origin, natural_key_hash, version, created_at, updated_at)
         select gen_random_uuid(), ?::uuid, null, 'prefix', s.p, lower(s.p), '', s.p, 'ignore', 'always', 410, 'none', false, false,
           'manual', encode(sha256(convert_to(?::text || chr(10) || '' || chr(10) || 'prefix' || chr(10) || s.p || chr(10) || '', 'UTF8')), 'hex'),
           1, now(), now()
           from (select ? || g::text as p from generate_series(1, ?::int) g) s`,
        [channelId, channelId, prefix, count],
      );
    try {
      if (fill > 0) await insertPatterns(connection, `/fill-${tag}/`, fill);
      const saved = await whileHeld(
        async (holder) => {
          await insertPatterns(holder, `/late-${tag}/`, 1);
        },
        () =>
          h.app.inject({
            method: 'POST',
            url: `${BASE}/rules`,
            cookies: ADMIN,
            payload: { salesChannelId: channelId, languageCode: null, matchType: 'prefix', source: `/single-${tag}`, target: { kind: 'path', path: `/single-target-${tag}` } },
          }),
      );
      expect(saved.statusCode, saved.body).toBe(422);
      expect((saved.json() as { error: { code: string; details: { limit: string } } }).error).toMatchObject({
        code: 'URL_REDIRECT_LIMIT_REACHED',
        details: { limit: 'patterns' },
      });
      expect(await storedSources([`/single-${tag}`])).toEqual([]);
    } finally {
      await connection.execute(`delete from url_redirect_rules where source_path like ? or source_path like ? or source_path = ?`, [
        `/fill-${tag}/%`,
        `/late-${tag}/%`,
        `/single-${tag}`,
      ]);
    }
  });

  it('returns as a conflict, and does not write, a rule whose revert would restore a folded variant of a rule committed since (T082a)', async () => {
    const tag = randomUUID().slice(0, 8);
    const upper = await create(`/Rev-${tag}`, `/upper-${tag}`);
    expect(upper.statusCode, upper.body).toBe(201);
    const applied = await importFile(`action,channel,source\ndelete,${channelCode},/Rev-${tag}\n`, `?fileName=rev-${tag}.csv`);
    expect(applied.statusCode, applied.body).toBe(200);
    const importId = (applied.json() as { data: { importId: string; summary: { deleted: number } } }).data.importId;
    expect((applied.json() as { data: { summary: { deleted: number } } }).data.summary.deleted).toBe(1);
    // Free once the import deleted /Rev: the channel ignores case, so it is /Rev's folded variant.
    const lower = await create(`/rev-${tag}`, `/lower-${tag}`);
    expect(lower.statusCode, lower.body).toBe(201);
    try {
      const reverted = await h.app.inject({ method: 'POST', url: `${BASE}/imports/${importId}/revert`, cookies: ADMIN });
      expect(reverted.statusCode, reverted.body).toBe(200);
      expect((reverted.json() as { data: { reverted: number; conflicts: Array<{ ruleId: string }> } }).data).toMatchObject({
        reverted: 0,
        conflicts: [{ ruleId: idOf(upper) }],
      });
      expect(await storedSources([`/Rev-${tag}`, `/rev-${tag}`])).toEqual([`/rev-${tag}`]);
    } finally {
      await h.app.inject({ method: 'DELETE', url: `${BASE}/rules/${idOf(lower)}`, cookies: ADMIN });
    }
  });

  it('holds no per-key lock while the import waits for url_redirects:rules (T082a)', async () => {
    const tag = randomUUID().slice(0, 8);
    const keys = [`/nk-a-${tag}`, `/nk-b-${tag}`].map((path) => naturalKeyLockKey(channelId, path));
    let held = -1;
    const applied = await whileHeld(
      async () => undefined,
      () =>
        importFile(
          `channel,source,target_type,target\n${channelCode},/NK-A-${tag},path,/nk-target-a-${tag}\n${channelCode},/nk-b-${tag},path,/nk-target-b-${tag}\n`,
          `?fileName=nk-${tag}.csv`,
        ),
      async () => {
        const rows = await h
          .em()
          .fork()
          .getConnection()
          .execute<Array<{ n: number }>>(
            `select count(*)::int as n from pg_locks l
              where l.locktype = 'advisory' and l.objsubid = 1
                and l.database = (select oid from pg_database where datname = current_database())
                and ((l.classid::bigint << 32) | l.objid::bigint) in (?::bigint, ?::bigint)`,
            keys,
          );
        held = rows[0]!.n;
      },
    );
    expect(applied.statusCode, applied.body).toBe(200);
    expect(held, 'the import held a url_redirects:nk lock').toBe(0);
    const ids = await h
      .em()
      .fork()
      .getConnection()
      .execute<Array<{ id: string }>>(`select id from url_redirect_rules where source_path in (?, ?)`, [`/NK-A-${tag}`, `/nk-b-${tag}`]);
    expect(ids).toHaveLength(2);
    for (const { id } of ids) await h.app.inject({ method: 'DELETE', url: `${BASE}/rules/${id}`, cookies: ADMIN });
  });
});
