import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Redis } from 'ioredis';
import {
  URL_REDIRECT_NOT_FOUND_DIRECT_PER_IP,
  URL_REDIRECT_NOT_FOUND_DIRECT_PER_WINDOW,
  URL_REDIRECT_NOT_FOUND_NEW_PER_WINDOW,
  URL_REDIRECT_TELEMETRY_WINDOW_MS,
  urlRedirectNotFoundListResponseSchema,
  type CompiledRedirectMap,
} from '@endora-commerce/contracts';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';

/**
 * `specs/213-url-redirects/` T094 (`contracts/storefront-map.md` §5; research R-10; review 4, 5)
 * — `POST /api/v1/storefront/url-redirects/telemetry`:
 *
 * - open to any caller (`salesChannelAccess: 'open'`), body at most 64 KB, rate-limited, `202`
 *   with no body;
 * - the channel is the request's, never the body's; a rule id that is not in that channel's public
 *   map is ignored; each path is normalised again, its query dropped, and filtered again with
 *   `notFoundPathAdmissible` on its logical path;
 * - **quotas per channel per five-minute window**: a flush whose socket peer is a trusted proxy and
 *   that carries no forwarded address counts against the 2 000 new paths only; any other caller is
 *   direct, cut at 200 new paths per address, and every direct caller together at 500 — so two
 *   addresses flooding cannot keep the storefront's flush from adding its paths. A path over a quota
 *   is counted as dropped.
 *
 * What a flush leaves is read the way an operator reads it: after the maintenance task has persisted
 * the window, through `GET /not-found` and the rule's `hitCount`. Its answer to the module being off
 * is `off-state.test.ts`'s.
 */

const ADMIN = { b2b_session: 'stub-admin-session' };
const BASE = '/api/v1/admin/url-redirects';
const TELEMETRY = '/api/v1/storefront/url-redirects/telemetry';
const RESERVED_SETTING = 'cms.reserved_slug_segments';
/** The storefront server, listed in `TRUSTED_PROXY_ADDRESSES`. */
const STOREFRONT_PEER = '10.213.8.1';

describe('url_redirects telemetry route (213 T094)', () => {
  let h: BackendServerHandle;
  const tag = randomUUID().slice(0, 8);
  const channel = (name: string) => ({ id: randomUUID(), code: `tl-${name}-${tag}` });
  const main = channel('main');
  const other = channel('other');
  const trustedOnly = channel('trusted');
  const direct = channel('direct');
  const mixed = channel('mixed');
  const forwarded = channel('fwd');
  const channels = [main, other, trustedOnly, direct, mixed, forwarded];
  let ruleId = '';
  let otherRuleId = '';
  let address = 0;
  const nextIp = () => `203.0.113.${(address += 1)}`;

  const sql = (query: string, params: unknown[] = []) => h.em().getConnection().execute(query, params);
  const redis = () => h.container.resolve<Redis>('redis');
  const persist = () => h.container.resolve<{ persistTelemetry(): Promise<unknown> }>('urlRedirectMaintenanceService').persistTelemetry();

  const at = new Date().toISOString();
  const paths = (prefix: string, count: number) =>
    Array.from({ length: count }, (_, i) => ({ path: `/${prefix}-${tag}-${i}`, count: 1, firstAt: at, lastAt: at }));

  const flush = (input: {
    readonly channel: { code: string };
    readonly body: unknown;
    readonly peer?: string;
    readonly forwardedFor?: string;
    readonly raw?: string;
  }) =>
    h.app.inject({
      method: 'POST',
      url: TELEMETRY,
      headers: {
        'x-sales-channel': input.channel.code,
        'content-type': 'application/json',
        ...(input.forwardedFor === undefined ? {} : { 'x-forwarded-for': input.forwardedFor }),
      },
      remoteAddress: input.peer ?? STOREFRONT_PEER,
      payload: input.raw ?? JSON.stringify(input.body),
    });

  const accepted = async (res: Awaited<ReturnType<typeof flush>>) => {
    expect(res.statusCode, res.body).toBe(202);
    expect(res.body).toBe('');
  };

  const log = async (channelId: string, extra = '') => {
    const res = await h.app.inject({ method: 'GET', url: `${BASE}/not-found?channelId=${channelId}&limit=200&includeDismissed=true${extra}`, cookies: ADMIN });
    expect(res.statusCode, res.body).toBe(200);
    return urlRedirectNotFoundListResponseSchema.parse(res.json());
  };

  /** Every logged path of a channel, page by page. */
  const loggedPaths = async (channelId: string): Promise<string[]> => {
    const out: string[] = [];
    let cursor: string | null = null;
    do {
      const page = await log(channelId, cursor === null ? '' : `&cursor=${encodeURIComponent(cursor)}`);
      out.push(...page.data.map((entry) => entry.path));
      cursor = page.nextCursor;
    } while (cursor !== null);
    return out;
  };

  /** Each quota case runs inside one five-minute window: wait out a window about to close. */
  const freshWindow = async () => {
    const left = URL_REDIRECT_TELEMETRY_WINDOW_MS - (Date.now() % URL_REDIRECT_TELEMETRY_WINDOW_MS);
    if (left < 30_000) await new Promise((resolve) => setTimeout(resolve, left + 100));
  };

  const publicMap = async (code: string): Promise<CompiledRedirectMap> => {
    const res = await h.app.inject({ method: 'GET', url: '/api/v1/storefront/url-redirects/map', headers: { 'x-sales-channel': code } });
    expect(res.statusCode, res.body).toBe(200);
    return (res.json() as { data: CompiledRedirectMap }).data;
  };

  const createRule = async (salesChannelId: string, source: string) => {
    const res = await h.app.inject({
      method: 'POST',
      url: `${BASE}/rules`,
      cookies: ADMIN,
      payload: { salesChannelId, languageCode: null, matchType: 'exact', source, target: { kind: 'path', path: `/to-${tag}` } },
    });
    expect(res.statusCode, res.body).toBe(201);
    return (res.json() as { data: { id: string } }).data.id;
  };

  const hitCount = async (id: string) => {
    const res = await h.app.inject({ method: 'GET', url: `${BASE}/rules/${id}`, cookies: ADMIN });
    expect(res.statusCode, res.body).toBe(200);
    return (res.json() as { data: { hitCount: number; lastHitAt: string | null } }).data;
  };

  beforeAll(async () => {
    const previous = process.env['TRUSTED_PROXY_ADDRESSES'];
    process.env['TRUSTED_PROXY_ADDRESSES'] = STOREFRONT_PEER;
    try {
      h = await setupBackendServer();
    } finally {
      if (previous === undefined) delete process.env['TRUSTED_PROXY_ADDRESSES'];
      else process.env['TRUSTED_PROXY_ADDRESSES'] = previous;
    }
    for (const c of channels) {
      await sql(
        `insert into sales_channels (id, code, name, default_language, languages, currencies, default_currency, active, created_at, updated_at)
         values (?, ?, '{"en-US":"213 telemetry"}'::jsonb, 'en-US', '["en-US", "pl-PL"]'::jsonb, '["PLN"]'::jsonb, 'PLN', true, now(), now())`,
        [c.id, c.code],
      );
    }
    // The deployment's mirror of the storefront's reserved areas (research R-10).
    const reserved = await h.app.inject({
      method: 'PUT',
      url: `/api/v1/admin/settings/${encodeURIComponent(RESERVED_SETTING)}/value`,
      cookies: ADMIN,
      payload: { scope: 'all', value: ['returns', 'compare', 'invitations', 'account'] },
    });
    expect(reserved.statusCode, reserved.body).toBe(200);
    ruleId = await createRule(main.id, `/hit-${tag}`);
    otherRuleId = await createRule(other.id, `/elsewhere-${tag}`);
    // Persist and drop whatever an earlier file left, so this file reads its own counts.
    await persist();
  });

  afterAll(async () => {
    if (h) {
      const ids = channels.map((c) => c.id);
      await sql(`delete from url_redirect_not_found_paths where sales_channel_id in (${ids.map(() => '?').join(', ')})`, ids);
      await sql(`delete from url_redirect_rules where source_display like ?`, [`%${tag}%`]);
      await sql(`delete from url_redirect_channel_states where sales_channel_id in (${ids.map(() => '?').join(', ')})`, ids);
      await h.app.inject({ method: 'DELETE', url: `/api/v1/admin/settings/${encodeURIComponent(RESERVED_SETTING)}/values`, cookies: ADMIN });
      await teardownBackendServer(h);
    }
  });

  it('answers 202 with no body, and logs the paths after the window is persisted', async () => {
    await accepted(await flush({ channel: main, body: { notFound: [{ path: `/nothing-here-${tag}`, count: 5, firstAt: at, lastAt: at }] } }));
    await persist();
    const page = await log(main.id);
    expect(page.data).toEqual([expect.objectContaining({ path: `/nothing-here-${tag}`, hits: 5, salesChannelId: main.id, dismissedAt: null })]);
  });

  it('refuses a body over 64 KB, and one the contract does not describe', async () => {
    const big = JSON.stringify({ notFound: [{ path: `/${'a'.repeat(2_000)}`, count: 1, firstAt: at, lastAt: at }], pad: 'x'.repeat(70_000) });
    expect((await flush({ channel: main, body: null, raw: big })).statusCode).toBe(413);
    const res = await flush({ channel: main, body: { notFound: [{ path: '/x', count: 1, firstAt: at, lastAt: at, referrer: 'https://a.test/' }] } });
    expect(res.statusCode, res.body).toBe(400);
  });

  it('counts a hit only on a rule of the request channel\'s public map', async () => {
    expect((await publicMap(main.code)).rules.id).toContain(ruleId);
    expect((await publicMap(other.code)).rules.id).toContain(otherRuleId);
    const before = await hitCount(ruleId);
    const lastAt = new Date(Date.now() - 1_000).toISOString();
    await accepted(
      await flush({
        channel: main,
        body: {
          hits: [
            { ruleId, count: 120, lastAt },
            { ruleId: otherRuleId, count: 7, lastAt },
            { ruleId: randomUUID(), count: 3, lastAt },
          ],
        },
      }),
    );
    await persist();
    const after = await hitCount(ruleId);
    expect(after.hitCount - before.hitCount).toBe(120);
    expect(after.lastHitAt).toBe(lastAt);
    // The other channel's rule was sent on the wrong channel: not counted.
    expect((await hitCount(otherRuleId)).hitCount).toBe(0);
  });

  it('takes the channel from the request, never from the body, and filters each path again (review 4)', async () => {
    await accepted(
      await flush({
        channel: other,
        body: {
          notFound: [
            { path: `/kept-${tag}?utm_source=mail`, count: 1, firstAt: at, lastAt: at },
            { path: `/p/old-product-${tag}`, count: 1, firstAt: at, lastAt: at },
            { path: '/returns/track/abc', count: 1, firstAt: at, lastAt: at },
            { path: '/en/returns/track/abc', count: 1, firstAt: at, lastAt: at },
            { path: '/en/compare/share/abc', count: 1, firstAt: at, lastAt: at },
            { path: '/pl/invitations/abc', count: 1, firstAt: at, lastAt: at },
            { path: '/mail/someone@example.com', count: 1, firstAt: at, lastAt: at },
            { path: '/x/AbC123dEf456GhI789jKl0', count: 1, firstAt: at, lastAt: at },
            { path: '/api/v1/anything', count: 1, firstAt: at, lastAt: at },
          ],
        },
      }),
    );
    await persist();
    expect((await loggedPaths(other.id)).sort()).toEqual([`/kept-${tag}`, `/p/old-product-${tag}`].sort());
    expect(await loggedPaths(main.id)).not.toContain(`/kept-${tag}`);
  });

  it('lets the storefront\'s own flush add up to 2 000 new paths, and counts the rest as dropped', async () => {
    await freshWindow();
    for (let i = 0; i < 4; i += 1) await accepted(await flush({ channel: trustedOnly, body: { notFound: paths(`t${i}`, 500) } }));
    await accepted(await flush({ channel: trustedOnly, body: { notFound: paths('t-over', 10), dropped: 3 } }));
    await persist();
    expect(await loggedPaths(trustedOnly.id)).toHaveLength(URL_REDIRECT_NOT_FOUND_NEW_PER_WINDOW);
    // Ten over the quota, and three the storefront dropped itself.
    expect((await log(trustedOnly.id)).droppedLastDay).toBe(13);
  });

  it('cuts a direct caller at 200 new paths per address, and every direct caller together at 500', async () => {
    await freshWindow();
    const first = nextIp();
    await accepted(await flush({ channel: direct, peer: first, body: { notFound: paths('d1', 250) } }));
    await persist();
    expect(await loggedPaths(direct.id)).toHaveLength(URL_REDIRECT_NOT_FOUND_DIRECT_PER_IP);
    for (const prefix of ['d2', 'd3', 'd4']) await accepted(await flush({ channel: direct, peer: nextIp(), body: { notFound: paths(prefix, 200) } }));
    await persist();
    expect(await loggedPaths(direct.id)).toHaveLength(URL_REDIRECT_NOT_FOUND_DIRECT_PER_WINDOW);
    expect((await log(direct.id)).droppedLastDay).toBe(50 + 300);
  });

  it('keeps two direct addresses flooding from stopping the storefront\'s flush', async () => {
    await freshWindow();
    for (let round = 0; round < 3; round += 1) {
      for (const peer of ['198.51.100.7', '198.51.100.8']) {
        await accepted(await flush({ channel: mixed, peer, body: { notFound: paths(`flood-${peer}-${round}`, 300) } }));
      }
    }
    await accepted(await flush({ channel: mixed, body: { notFound: paths('storefront', 500) } }));
    await persist();
    const logged = await loggedPaths(mixed.id);
    expect(logged.filter((p) => p.startsWith('/storefront-'))).toHaveLength(500);
    expect(logged.filter((p) => p.startsWith('/flood-'))).toHaveLength(2 * URL_REDIRECT_NOT_FOUND_DIRECT_PER_IP);
  });

  it('treats a flush that carries a forwarded address as a direct caller\'s, even from the storefront', async () => {
    await freshWindow();
    await accepted(await flush({ channel: forwarded, forwardedFor: '192.0.2.44', body: { notFound: paths('fwd', 250) } }));
    await persist();
    expect(await loggedPaths(forwarded.id)).toHaveLength(URL_REDIRECT_NOT_FOUND_DIRECT_PER_IP);
  });

  it('keeps no caller address anywhere it writes', async () => {
    const peer = '203.0.113.250';
    await accepted(await flush({ channel: direct, peer, body: { notFound: paths('trace', 1) } }));
    const keys = await redis().keys('url_redirects:*');
    expect(keys.filter((key) => key.includes(peer))).toEqual([]);
    for (const key of keys.filter((k) => k.startsWith('url_redirects:nf'))) {
      const type = await redis().type(key);
      const dump =
        type === 'hash' ? JSON.stringify(await redis().hgetall(key)) : type === 'zset' ? JSON.stringify(await redis().zrange(key, 0, -1, 'WITHSCORES')) : '';
      expect(dump, key).not.toContain(peer);
    }
    await persist();
  });
});
