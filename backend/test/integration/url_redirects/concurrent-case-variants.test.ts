import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SalesChannel } from '@endora-commerce/platform/kernel';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';

/**
 * `specs/213-url-redirects/` owner ruling OD-2 with research R-22 §3 step 1: the unique index is on
 * the case-preserved natural key, so it cannot see `/Foo` and `/foo` collide on a channel that
 * ignores case. Two such creates racing each other both pass the service's pre-check; the
 * per-folded-key advisory lock (`lockNaturalKeys`) taken inside the write transaction, before the
 * re-check, lets exactly one through — whichever arrives first.
 */

const ADMIN = { b2b_session: 'stub-admin-session' };
const BASE = '/api/v1/admin/url-redirects';
const SETTING = 'url_redirects.case_sensitive';

describe('url_redirects concurrent case-variant creates (OD-2, R-22 §3 step 1)', () => {
  let h: BackendServerHandle;
  let channelId: string;
  let channelCode: string;

  beforeAll(async () => {
    h = await setupBackendServer();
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
});
