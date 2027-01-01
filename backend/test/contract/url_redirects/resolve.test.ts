import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Redis } from 'ioredis';
import { urlRedirectResolveAnswerSchema, type CompiledRedirectMap, type UrlAddressSource } from '@endora-commerce/contracts';
import { withModuleOff } from '../../helpers/off-state.js';
import { addOrganizationChannels, setChannelAnonymousAccess } from '../../helpers/sales-channel-access.js';
import { seedOtherTestCustomer } from '../../helpers/seed-organizations.js';
import { OTHER_TEST_ORGANIZATION_ID, TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';

/**
 * `specs/213-url-redirects/` T037a — `POST /api/v1/storefront/url-redirects/resolve`
 * (`contracts/storefront-map.md` §7; ruling OQ-6 as amended; review B1, B2, S1, 16).
 *
 * The lazy tier answered for one signed-in visitor: an entity target the visitor's audience may see
 * is a redirect, and every negative — no rule, a hidden or deleted target, a disabled rule, an
 * anonymous or rate-limited caller — is one indistinguishable `none`, never sooner than the floor.
 * The limiter spends the visitor's session bucket always, and the forwarded visitor address's bucket
 * when the peer is a configured trusted proxy (the storefront server).
 */

const ADMIN = { b2b_session: 'stub-admin-session' };
const BASE = '/api/v1/admin/url-redirects';
const RESOLVE = '/api/v1/storefront/url-redirects/resolve';
const HOSTS_SETTING = 'url_redirects.allowed_external_hosts';
/** The storefront server, listed in `TRUSTED_PROXY_ADDRESSES` for the main instance. */
const STOREFRONT_PEER = '10.213.0.1';
/** The lower bound of the floor: `max(50 ms, measured p99)`. */
const FLOOR_MS = 50;
/** Signed-in buyers of `TEST_ORGANIZATION_ID`, the restricted product's audience. */
const BUYERS = [
  'stub-customer-session',
  'stub-customer-session-rfq',
  'stub-empty-draft-customer-session',
  'stub-regular-user-session',
  'stub-customer-session-cl-a',
  'stub-customer-session-cl-b',
  'stub-customer-session-race-a',
  'stub-customer-session-race-b',
] as const;
const OUTSIDER = 'stub-customer-session-other-org';
/** Headers that differ per response whatever the answer. */
const PER_RESPONSE_HEADERS = new Set(['date', 'x-request-id']);

describe('url_redirects lazy resolve (213 T037a)', () => {
  let h: BackendServerHandle;
  /** A second API instance on the same Redis, without the trusted-proxy setting. */
  let h2: BackendServerHandle;
  const tag = randomUUID().slice(0, 8);
  const channelA = { id: randomUUID(), code: `urv-a-${tag}` };
  const channelB = { id: randomUUID(), code: `urv-b-${tag}` };
  const closed = { id: randomUUID(), code: `urv-c-${tag}` };
  const restricted = randomUUID();
  const doomed = randomUUID();
  const slug = (name: string) => `${name}-${tag}`;
  const sql = (text: string, params: unknown[] = []) => h.em().getConnection().execute(text, params);
  const source = {
    hidden: `/hidden-old-${tag}`,
    deleted: `/deleted-old-${tag}`,
    disabled: `/disabled-old-${tag}`,
    closedPath: `/closed-path-${tag}`,
    closedUrl: `/closed-url-${tag}`,
    closedGone: `/closed-gone-${tag}`,
    closedEntity: `/closed-entity-${tag}`,
  };

  const createRule = async (payload: Record<string, unknown>) => {
    const res = await h.app.inject({
      method: 'POST',
      url: `${BASE}/rules`,
      cookies: ADMIN,
      payload: { languageCode: null, matchType: 'exact', ...payload },
    });
    expect(res.statusCode, res.body).toBe(201);
    return (res.json() as { data: { id: string } }).data.id;
  };

  interface ResolveCall {
    readonly server?: BackendServerHandle;
    readonly channel?: string;
    readonly session?: string | null;
    readonly path: string;
    readonly search?: string;
    readonly peer?: string;
    readonly forwardedFor?: string;
  }

  const resolve = async (call: ResolveCall) => {
    const started = performance.now();
    const res = await (call.server ?? h).app.inject({
      method: 'POST',
      url: RESOLVE,
      headers: {
        'x-sales-channel': call.channel ?? channelA.code,
        ...(call.forwardedFor === undefined ? {} : { 'x-forwarded-for': call.forwardedFor }),
      },
      ...(call.session === null ? {} : { cookies: { b2b_session: call.session ?? BUYERS[0] } }),
      ...(call.peer === undefined ? {} : { remoteAddress: call.peer }),
      payload: { path: call.path, search: call.search ?? '', language: null },
    });
    return { res, elapsed: performance.now() - started };
  };

  const answerOf = (res: { statusCode: number; body: string; json(): unknown }) => {
    expect(res.statusCode, res.body).toBe(200);
    return urlRedirectResolveAnswerSchema.parse(res.json());
  };

  const comparableHeaders = (headers: Record<string, unknown>) =>
    Object.fromEntries(Object.entries(headers).filter(([name]) => !PER_RESPONSE_HEADERS.has(name.toLowerCase())));

  const clearLimiter = async () => {
    const redis = h.container.resolve<Redis>('redis');
    const keys = await redis.keys('url_redirects:rl:resolve:*');
    if (keys.length > 0) await redis.del(keys);
  };

  const compile = (channelId: string) =>
    h.container.resolve<{ compile(channelId: string): Promise<unknown> }>('urlRedirectCompileService').compile(channelId);

  beforeAll(async () => {
    // Read by `buildServer` when the server is built, so the second instance is built first.
    h2 = await setupBackendServer();
    const previous = process.env['TRUSTED_PROXY_ADDRESSES'];
    process.env['TRUSTED_PROXY_ADDRESSES'] = STOREFRONT_PEER;
    try {
      h = await setupBackendServer();
    } finally {
      if (previous === undefined) delete process.env['TRUSTED_PROXY_ADDRESSES'];
      else process.env['TRUSTED_PROXY_ADDRESSES'] = previous;
    }
    await seedOtherTestCustomer(h.em());
    for (const channel of [channelA, channelB, closed]) {
      await sql(
        `insert into sales_channels (id, code, name, default_language, languages, currencies, default_currency, active, created_at, updated_at)
         values (?, ?, '{"en-US":"213 resolve"}'::jsonb, 'en-US', '["en-US"]'::jsonb, '["PLN"]'::jsonb, 'PLN', true, now(), now())`,
        [channel.id, channel.code],
      );
    }
    for (const org of [TEST_ORGANIZATION_ID, OTHER_TEST_ORGANIZATION_ID]) {
      await addOrganizationChannels(h, org, [channelA.code, channelB.code, closed.code]);
    }
    await setChannelAnonymousAccess(h, closed.code, false);
    for (const [id, name] of [
      [restricted, 'restricted'],
      [doomed, 'doomed'],
    ] as const) {
      await sql(
        `insert into products (id, sku, slug, type, status, name, description, visibility, allowed_organization_ids, created_at, updated_at)
         values (?, ?, ?, 'simple', 'active', 'Resolve product', null, 'organization_restricted', ?::jsonb, now(), now())`,
        [id, `URV-${name}-${tag}`.toUpperCase(), slug(name), JSON.stringify([TEST_ORGANIZATION_ID])],
      );
      for (const channel of [channelA, channelB, closed]) {
        await sql(`insert into sales_channel_products (sales_channel_id, product_id) values (?, ?)`, [channel.id, id]);
      }
    }
    const hosts = await h.app.inject({
      method: 'PUT',
      url: `/api/v1/admin/settings/${encodeURIComponent(HOSTS_SETTING)}/value`,
      cookies: ADMIN,
      payload: { scope: 'all', value: 'partner.example' },
    });
    expect(hosts.statusCode, hosts.body).toBe(200);
    const entity = (entityId: string) => ({ kind: 'entity', entityType: 'product', entityId });
    await createRule({ salesChannelId: channelA.id, source: source.hidden, target: entity(restricted) });
    await createRule({ salesChannelId: channelA.id, source: source.deleted, target: entity(doomed) });
    await createRule({ salesChannelId: channelA.id, source: source.disabled, target: entity(restricted), enabled: false });
    await createRule({ salesChannelId: closed.id, source: source.closedPath, statusCode: 302, target: { kind: 'path', path: `/closed-to-${tag}` } });
    await createRule({ salesChannelId: closed.id, source: source.closedUrl, target: { kind: 'url', url: `https://partner.example/away-${tag}` } });
    await createRule({ salesChannelId: closed.id, source: source.closedGone, statusCode: 410, target: { kind: 'none' } });
    await createRule({ salesChannelId: closed.id, source: source.closedEntity, target: entity(restricted) });
    // The doomed product goes after its rule was accepted; the next compile asks the owner again.
    await sql(`update products set deleted_at = now() where id = ?`, [doomed]);
    for (const channel of [channelA, channelB, closed]) await compile(channel.id);
  });

  afterAll(async () => {
    if (h) {
      const ids = [channelA.id, channelB.id, closed.id];
      await sql(`delete from url_redirect_rules where source_display like ?`, [`%${tag}%`]);
      await sql(`delete from url_redirect_channel_states where sales_channel_id in (?, ?, ?)`, ids);
      await sql(`delete from sales_channel_products where product_id in (?, ?)`, [restricted, doomed]);
      await sql(`delete from products where id in (?, ?)`, [restricted, doomed]);
      await clearLimiter();
      await h.app.inject({ method: 'DELETE', url: `/api/v1/admin/settings/${encodeURIComponent(HOSTS_SETTING)}/values`, cookies: ADMIN });
      await teardownBackendServer(h);
    }
    if (h2) await teardownBackendServer(h2);
  });

  beforeEach(async () => {
    await clearLimiter();
  });

  it('redirects a buyer of the target audience asking by path, privately, and answers an outsider none', async () => {
    const { res } = await resolve({ path: source.hidden });
    expect(answerOf(res)).toEqual({ kind: 'redirect', status: 301, location: `/en/p/${slug('restricted')}` });
    expect(res.headers['cache-control']).toBe('private, no-store');

    const outsider = await resolve({ path: source.hidden, session: OUTSIDER });
    expect(answerOf(outsider.res)).toEqual({ kind: 'none' });
    expect(outsider.res.headers['cache-control']).toBe('private, no-store');
  });

  it('answers an anonymous caller none without reading the lazy set, the owner or the limiter', async () => {
    const service = h.container.resolve<{ lazySet(channelId: string): Promise<CompiledRedirectMap> }>('urlRedirectCompileService');
    const registry = h.container.resolve<{ lookup(type: string): { source: UrlAddressSource } | null }>('urlAddressSourceRegistry');
    const redis = h.container.resolve<Redis>('redis');
    const lazySet = vi.spyOn(service, 'lazySet');
    const visible = vi.spyOn(registry.lookup('product')!.source, 'visibleAddress');
    const evalCall = vi.spyOn(redis, 'eval');
    const getCall = vi.spyOn(redis, 'get');
    try {
      const { res } = await resolve({ path: source.hidden, session: null });
      expect(answerOf(res)).toEqual({ kind: 'none' });
      expect(lazySet).not.toHaveBeenCalled();
      expect(visible).not.toHaveBeenCalled();
      expect(evalCall).not.toHaveBeenCalled();
      expect(getCall.mock.calls.filter(([key]) => String(key).startsWith('url_redirects:'))).toEqual([]);
      expect(await redis.keys('url_redirects:rl:resolve:*')).toEqual([]);
    } finally {
      lazySet.mockRestore();
      visible.mockRestore();
      evalCall.mockRestore();
      getCall.mockRestore();
    }
  });

  it('answers every negative with the same body and headers', async () => {
    const negatives = [
      await resolve({ path: `/nothing-${tag}` }),
      await resolve({ path: source.hidden, session: OUTSIDER }),
      await resolve({ path: source.deleted }),
      await resolve({ path: source.disabled }),
      await resolve({ path: source.hidden, session: null }),
    ];
    // A rate-limited buyer who would otherwise be redirected.
    for (let i = 0; i < 10; i++) await resolve({ path: `/drain-${i}-${tag}`, session: BUYERS[1] });
    negatives.push(await resolve({ path: source.hidden, session: BUYERS[1] }));

    const [first, ...rest] = negatives.map(({ res }) => res);
    expect(answerOf(first!)).toEqual({ kind: 'none' });
    for (const res of rest) {
      expect(res.statusCode).toBe(200);
      expect(res.body).toBe(first!.body);
      expect(comparableHeaders(res.headers)).toEqual(comparableHeaders(first!.headers));
    }
  });

  it('answers none when the limiter store rejects, as every other negative (review S4)', async () => {
    const redis = h.container.resolve<Redis>('redis');
    const reference = (await resolve({ path: `/nothing-${tag}` })).res;
    const failing = vi.spyOn(redis, 'eval').mockRejectedValueOnce(new Error('store unavailable'));
    try {
      const { res, elapsed } = await resolve({ path: source.hidden });
      expect(failing).toHaveBeenCalledTimes(1);
      expect(answerOf(res)).toEqual({ kind: 'none' });
      expect(res.body).toBe(reference.body);
      expect(comparableHeaders(res.headers)).toEqual(comparableHeaders(reference.headers));
      expect(elapsed).toBeGreaterThanOrEqual(FLOOR_MS);
    } finally {
      failing.mockRestore();
    }
    // The store back, the same buyer is answered again.
    expect(answerOf((await resolve({ path: source.hidden })).res).kind).toBe('redirect');
  });

  it('never answers sooner than the floor, for a hit or any negative', async () => {
    const timed = [
      await resolve({ path: source.hidden }),
      await resolve({ path: `/nothing-${tag}` }),
      await resolve({ path: source.hidden, session: OUTSIDER }),
      await resolve({ path: source.hidden, session: null }),
    ];
    for (const { elapsed } of timed) expect(elapsed).toBeGreaterThanOrEqual(FLOOR_MS);
  });

  describe('rate limit, keyed on the session and the forwarded visitor address', () => {
    const drain = async (call: Omit<ResolveCall, 'path'>, times = 10) => {
      for (let i = 0; i < times; i++) await resolve({ ...call, path: `/drain-${i}-${tag}` });
    };
    const probe = async (call: Omit<ResolveCall, 'path'>) => answerOf((await resolve({ ...call, path: source.hidden })).res).kind;

    it('gives two visitor addresses forwarded through one storefront server separate buckets', async () => {
      await drain({ session: BUYERS[0], peer: STOREFRONT_PEER, forwardedFor: '203.0.113.1' });
      // A fresh session from the same visitor address finds its address bucket spent.
      expect(await probe({ session: BUYERS[2], peer: STOREFRONT_PEER, forwardedFor: '203.0.113.1' })).toBe('none');
      expect(await probe({ session: BUYERS[2], peer: STOREFRONT_PEER, forwardedFor: '203.0.113.2' })).toBe('redirect');
    });

    it('stops one session rotating its forwarded address after its session bucket', async () => {
      for (let i = 0; i < 10; i++) {
        await resolve({ path: `/drain-${i}-${tag}`, session: BUYERS[0], peer: STOREFRONT_PEER, forwardedFor: `198.51.100.${i + 1}` });
      }
      expect(await probe({ session: BUYERS[0], peer: STOREFRONT_PEER, forwardedFor: '198.51.100.99' })).toBe('none');
    });

    it('stops several sessions from one forwarded address by that address bucket', async () => {
      await drain({ session: BUYERS[0], peer: STOREFRONT_PEER, forwardedFor: '203.0.113.7' }, 4);
      await drain({ session: BUYERS[1], peer: STOREFRONT_PEER, forwardedFor: '203.0.113.7' }, 3);
      await drain({ session: BUYERS[2], peer: STOREFRONT_PEER, forwardedFor: '203.0.113.7' }, 3);
      expect(await probe({ session: BUYERS[3], peer: STOREFRONT_PEER, forwardedFor: '203.0.113.7' })).toBe('none');
      expect(await probe({ session: BUYERS[3], peer: STOREFRONT_PEER, forwardedFor: '203.0.113.8' })).toBe('redirect');
    });

    it('refills the bucket at sixty a minute after the burst', async () => {
      await drain({ session: BUYERS[4] });
      expect(await probe({ session: BUYERS[4] })).toBe('none');
      await new Promise((resolve) => setTimeout(resolve, 1_100));
      expect(await probe({ session: BUYERS[4] })).toBe('redirect');
      expect(await probe({ session: BUYERS[4] })).toBe('none');
    });

    it('applies the session bucket alone without the trusted-proxy setting', async () => {
      await drain({ server: h2, session: BUYERS[0], peer: STOREFRONT_PEER, forwardedFor: '203.0.113.9' });
      expect(await probe({ server: h2, session: BUYERS[1], peer: STOREFRONT_PEER, forwardedFor: '203.0.113.9' })).toBe('redirect');
      expect(await probe({ server: h2, session: BUYERS[0], peer: STOREFRONT_PEER, forwardedFor: '203.0.113.10' })).toBe('none');
    });

    it('treats a junk session cookie as anonymous, which drains nothing', async () => {
      for (let i = 0; i < 15; i++) {
        const { res } = await resolve({ path: source.hidden, session: `junk-${i}-${tag}`, peer: STOREFRONT_PEER, forwardedFor: '203.0.113.11' });
        expect(answerOf(res)).toEqual({ kind: 'none' });
      }
      expect(await h.container.resolve<Redis>('redis').keys('url_redirects:rl:resolve:*')).toEqual([]);
      expect(await probe({ session: BUYERS[5], peer: STOREFRONT_PEER, forwardedFor: '203.0.113.11' })).toBe('redirect');
    });

    it('holds across two API instances sharing Redis', async () => {
      await drain({ session: BUYERS[6] });
      expect(await probe({ server: h2, session: BUYERS[6] })).toBe('none');
      expect(await probe({ server: h2, session: BUYERS[7] })).toBe('redirect');
    });
  });

  it("never answers one channel's rule on another channel", async () => {
    const { res } = await resolve({ channel: channelB.code, path: source.hidden });
    expect(answerOf(res)).toEqual({ kind: 'none' });
  });

  it('refuses an anonymous caller on a closed channel, and answers a signed-in one its path, URL and 410 rules', async () => {
    const anonymous = await resolve({ channel: closed.code, path: source.closedPath, session: null });
    expect(anonymous.res.statusCode).toBe(403);
    expect(anonymous.res.json().error.code).toBe('SALES_CHANNEL_SIGN_IN_REQUIRED');

    expect(answerOf((await resolve({ channel: closed.code, path: source.closedPath })).res)).toEqual({
      kind: 'redirect',
      status: 302,
      location: `/closed-to-${tag}`,
    });
    expect(answerOf((await resolve({ channel: closed.code, path: source.closedUrl })).res)).toEqual({
      kind: 'redirect',
      status: 301,
      location: `https://partner.example/away-${tag}`,
    });
    expect(answerOf((await resolve({ channel: closed.code, path: source.closedGone })).res)).toEqual({ kind: 'gone' });
    expect(answerOf((await resolve({ channel: closed.code, path: source.closedEntity })).res)).toEqual({
      kind: 'redirect',
      status: 301,
      location: `/en/p/${slug('restricted')}`,
    });
    expect(answerOf((await resolve({ channel: closed.code, path: source.closedEntity, session: OUTSIDER })).res)).toEqual({ kind: 'none' });
  });

  it('counts a hit for a redirect answered', async () => {
    const redis = h.container.resolve<Redis>('redis');
    const ruleId = ((await sql(`select id::text as id from url_redirect_rules where source_display = ?`, [source.hidden])) as Array<{ id: string }>)[0]!.id;
    const before = Number((await redis.hget('url_redirects:hits', ruleId)) ?? 0);
    await resolve({ path: source.hidden });
    expect(Number(await redis.hget('url_redirects:hits', ruleId))).toBe(before + 1);
    expect(Number(await redis.hget('url_redirects:hits', `${ruleId}:last`))).toBeGreaterThan(0);
  });

  it('refuses a body over the bound', async () => {
    const res = await h.app.inject({
      method: 'POST',
      url: RESOLVE,
      headers: { 'x-sales-channel': channelA.code },
      cookies: { b2b_session: BUYERS[0] },
      payload: { path: `/${'a'.repeat(2_000)}`, search: `?${'b'.repeat(1_000)}`, language: { code: 'en-US', logicalPath: `/${'c'.repeat(2_000)}`, prefix: '/en' } },
    });
    expect(res.statusCode).toBe(413);
  });

  it('answers 503 MODULE_DISABLED while the module is off', async () => {
    await withModuleOff('url_redirects', 'deactivated', async () => {
      const { res } = await resolve({ path: source.hidden });
      expect(res.statusCode).toBe(503);
      expect(res.json().error.code).toBe('MODULE_DISABLED');
    });
    expect(answerOf((await resolve({ path: source.hidden })).res).kind).toBe('redirect');
  });
});
