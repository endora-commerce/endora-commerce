import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  urlRedirectNotFoundListResponseSchema,
  urlRedirectRuleSchema,
  type CompiledRedirectMap,
  type UrlRedirectNotFoundEntry,
} from '@endora-commerce/contracts';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';

/**
 * `specs/213-url-redirects/` T100 — User Story 6, scenarios 1–6, end to end: the storefront's
 * flush (`POST /storefront/url-redirects/telemetry`), the five-minute task that persists it, the
 * daily cleanup, and what an operator reads and does on the not-found log and the rule list.
 *
 * 1. `/old-x` requested 40 times and `/old-y` twice: both listed, most frequent first, with first
 *    and last seen, without the query.
 * 2. **Create redirect** from an entry: the rule is saved and the entry leaves the open list; the
 *    channel's public map holds the rule, so the address now redirects.
 * 3. An address under a storefront area with personal or secret parts is not logged.
 * 4. The log switched off for the channel: nothing new is recorded; what was recorded stays.
 * 5. An entry not seen for longer than the retention (default 90 days) is removed by the daily
 *    cleanup; a younger one stays.
 * 6. A rule that matched 120 requests shows about 120 hits and its last hit, sorts by both — and the
 *    flush of its counters does not move its version, so an edit opened before it still saves.
 */

const ADMIN = { b2b_session: 'stub-admin-session' };
const BASE = '/api/v1/admin/url-redirects';
const TELEMETRY = '/api/v1/storefront/url-redirects/telemetry';
const SETTINGS = '/api/v1/admin/settings';
const RESERVED_SETTING = 'cms.reserved_slug_segments';
const LOG_SETTING = 'url_redirects.not_found_log_enabled';
/** The storefront server, listed in `TRUSTED_PROXY_ADDRESSES`. */
const STOREFRONT_PEER = '10.213.10.1';
const DAY_MS = 86_400_000;

describe('url_redirects not-found log, Story 6 (213 T100)', () => {
  let h: BackendServerHandle;
  const tag = randomUUID().slice(0, 8);
  const channel = { id: randomUUID(), code: `nf-${tag}` };

  const sql = (query: string, params: unknown[] = []) => h.em().getConnection().execute(query, params);
  const maintenance = () =>
    h.container.resolve<{ persistTelemetry(): Promise<unknown>; run(): Promise<void> }>('urlRedirectMaintenanceService');
  const compile = () => h.container.resolve<{ compile(channelId: string): Promise<unknown> }>('urlRedirectCompileService').compile(channel.id);

  const iso = (msAgo: number) => new Date(Date.now() - msAgo).toISOString();

  const flush = async (body: unknown) => {
    const res = await h.app.inject({
      method: 'POST',
      url: TELEMETRY,
      headers: { 'x-sales-channel': channel.code, 'content-type': 'application/json' },
      remoteAddress: STOREFRONT_PEER,
      payload: JSON.stringify(body),
    });
    expect(res.statusCode, res.body).toBe(202);
  };

  const report = (path: string, count: number) => flush({ notFound: [{ path, count, firstAt: iso(240_000), lastAt: iso(60_000) }] });

  const log = async (query = '') => {
    const res = await h.app.inject({ method: 'GET', url: `${BASE}/not-found?channelId=${channel.id}&limit=200${query}`, cookies: ADMIN });
    expect(res.statusCode, res.body).toBe(200);
    return urlRedirectNotFoundListResponseSchema.parse(res.json());
  };
  const ours = (entries: readonly UrlRedirectNotFoundEntry[]) => entries.filter((e) => e.path.includes(tag));

  const publicMap = async (): Promise<CompiledRedirectMap> => {
    const res = await h.app.inject({ method: 'GET', url: '/api/v1/storefront/url-redirects/map', headers: { 'x-sales-channel': channel.code } });
    expect(res.statusCode, res.body).toBe(200);
    return (res.json() as { data: CompiledRedirectMap }).data;
  };

  const ruleBody = (source: string) => ({
    salesChannelId: channel.id,
    languageCode: null,
    matchType: 'exact',
    source,
    target: { kind: 'path', path: `/new-home-${tag}` },
  });

  const setLog = (value: boolean) =>
    h.app.inject({
      method: 'PUT',
      url: `${SETTINGS}/${encodeURIComponent(LOG_SETTING)}/value`,
      cookies: ADMIN,
      payload: { scope: 'subset', salesChannelCodes: [channel.code], value },
    });

  beforeAll(async () => {
    const previous = process.env['TRUSTED_PROXY_ADDRESSES'];
    process.env['TRUSTED_PROXY_ADDRESSES'] = STOREFRONT_PEER;
    try {
      h = await setupBackendServer();
    } finally {
      if (previous === undefined) delete process.env['TRUSTED_PROXY_ADDRESSES'];
      else process.env['TRUSTED_PROXY_ADDRESSES'] = previous;
    }
    await sql(
      `insert into sales_channels (id, code, name, default_language, languages, currencies, default_currency, active, created_at, updated_at)
       values (?, ?, '{"en-US":"213 not-found log"}'::jsonb, 'en-US', '["en-US"]'::jsonb, '["PLN"]'::jsonb, 'PLN', true, now(), now())`,
      [channel.id, channel.code],
    );
    // The deployment's mirror of the storefront's reserved areas (research R-10).
    const reserved = await h.app.inject({
      method: 'PUT',
      url: `${SETTINGS}/${encodeURIComponent(RESERVED_SETTING)}/value`,
      cookies: ADMIN,
      payload: { scope: 'all', value: ['account', 'login', 'returns'] },
    });
    expect(reserved.statusCode, reserved.body).toBe(200);
    await compile();
    expect((await publicMap()).notFoundLog).toBe(true);
    // Persist whatever an earlier file left, so this file reads its own counts.
    await maintenance().persistTelemetry();
  });

  afterAll(async () => {
    if (h) {
      await sql(`delete from url_redirect_not_found_paths where sales_channel_id = ?`, [channel.id]);
      await sql(`delete from url_redirect_rules where source_display like ?`, [`%${tag}%`]);
      await sql(`delete from url_redirect_channel_states where sales_channel_id = ?`, [channel.id]);
      await h.app.inject({ method: 'DELETE', url: `${SETTINGS}/${encodeURIComponent(LOG_SETTING)}/values?salesChannelCodes=${channel.code}`, cookies: ADMIN });
      await h.app.inject({ method: 'DELETE', url: `${SETTINGS}/${encodeURIComponent(RESERVED_SETTING)}/values`, cookies: ADMIN });
      await teardownBackendServer(h);
    }
  });

  it('1 — lists /old-x (40) before /old-y (2), with first and last seen and no query', async () => {
    await report(`/old-x-${tag}`, 30);
    await report(`/old-x-${tag}?utm_source=mail`, 10);
    await report(`/old-y-${tag}`, 2);
    await maintenance().persistTelemetry();

    const entries = ours((await log()).data);
    expect(entries.map((e) => [e.path, e.hits])).toEqual([
      [`/old-x-${tag}`, 40],
      [`/old-y-${tag}`, 2],
    ]);
    for (const entry of entries) {
      expect(Date.parse(entry.firstSeenAt)).toBeLessThanOrEqual(Date.parse(entry.lastSeenAt));
      expect(entry.dismissedAt).toBeNull();
      expect(entry.resolvedRuleId).toBeNull();
    }
  });

  it('2 — Create redirect saves the rule and the entry leaves the open list; the address now redirects', async () => {
    const entry = ours((await log()).data).find((e) => e.path === `/old-y-${tag}`);
    expect(entry).toBeDefined();
    const created = await h.app.inject({
      method: 'POST',
      url: `${BASE}/rules`,
      cookies: ADMIN,
      payload: { ...ruleBody(entry!.path), notFoundEntryId: entry!.id },
    });
    expect(created.statusCode, created.body).toBe(201);
    const rule = urlRedirectRuleSchema.parse((created.json() as { data: unknown }).data);

    expect(ours((await log()).data).map((e) => e.path)).toEqual([`/old-x-${tag}`]);
    const all = ours((await log('&includeDismissed=true')).data);
    expect(all.find((e) => e.id === entry!.id)).toMatchObject({ resolvedRuleId: rule.id });

    await compile();
    expect((await publicMap()).rules.id).toContain(rule.id);
  });

  it('3 — never logs an address under a storefront area with personal or secret parts', async () => {
    await flush({
      notFound: [
        `/account/orders/${tag}`,
        `/login/${tag}`,
        `/returns/track/${tag}`,
        `/reset/${tag}-eyJhbGciOiJIUzI1NiJ9abcdEF12`,
        `/users/someone-${tag}@example.com`,
      ].map((path) => ({ path, count: 3, firstAt: iso(60_000), lastAt: iso(30_000) })),
    });
    await maintenance().persistTelemetry();
    const logged = ours((await log('&includeDismissed=true')).data).map((e) => e.path);
    expect(logged.filter((path) => /account|login|returns|reset|users/.test(path))).toEqual([]);
  });

  it('4 — with the log switched off nothing new is recorded, and what was recorded stays', async () => {
    const off = await setLog(false);
    expect(off.statusCode, off.body).toBe(200);
    await compile();
    expect((await publicMap()).notFoundLog).toBe(false);

    await report(`/while-off-${tag}`, 5);
    await report(`/old-x-${tag}`, 5);
    await maintenance().persistTelemetry();
    const entries = ours((await log()).data);
    expect(entries.map((e) => [e.path, e.hits])).toEqual([[`/old-x-${tag}`, 40]]);

    const on = await setLog(true);
    expect(on.statusCode, on.body).toBe(200);
    await compile();
    expect((await publicMap()).notFoundLog).toBe(true);
  });

  it('5 — the daily cleanup removes an entry not seen for longer than 90 days, and keeps a younger one', async () => {
    const insert = (path: string, lastSeenDaysAgo: number) =>
      sql(
        `insert into url_redirect_not_found_paths (id, sales_channel_id, path, truncated, hits, first_seen_at, last_seen_at)
         values (gen_random_uuid(), ?, ?, false, 1, ?, ?)`,
        [channel.id, path, new Date(Date.now() - 200 * DAY_MS), new Date(Date.now() - lastSeenDaysAgo * DAY_MS)],
      );
    await insert(`/stale-${tag}`, 91);
    await insert(`/kept-${tag}`, 89);
    expect(ours((await log()).data).map((e) => e.path)).toEqual(expect.arrayContaining([`/stale-${tag}`, `/kept-${tag}`]));

    await maintenance().run();

    const paths = ours((await log()).data).map((e) => e.path);
    expect(paths).not.toContain(`/stale-${tag}`);
    expect(paths).toContain(`/kept-${tag}`);
  });

  it('6 — a rule that matched 120 requests shows its hits and last hit, sorts by both, and keeps its version', async () => {
    const quiet = urlRedirectRuleSchema.parse(
      ((await h.app.inject({ method: 'POST', url: `${BASE}/rules`, cookies: ADMIN, payload: ruleBody(`/quiet-${tag}`) })).json() as { data: unknown }).data,
    );
    const busy = urlRedirectRuleSchema.parse(
      ((await h.app.inject({ method: 'POST', url: `${BASE}/rules`, cookies: ADMIN, payload: ruleBody(`/busy-${tag}`) })).json() as { data: unknown }).data,
    );
    await compile();
    expect((await publicMap()).rules.id).toEqual(expect.arrayContaining([quiet.id, busy.id]));

    const lastAt = iso(30_000);
    await flush({ hits: [{ ruleId: busy.id, count: 100, lastAt: iso(90_000) }] });
    await flush({ hits: [{ ruleId: busy.id, count: 20, lastAt }, { ruleId: quiet.id, count: 1, lastAt: iso(120_000) }] });
    await maintenance().persistTelemetry();

    const read = async (id: string) =>
      urlRedirectRuleSchema.parse(((await h.app.inject({ method: 'GET', url: `${BASE}/rules/${id}`, cookies: ADMIN })).json() as { data: unknown }).data);
    const counted = await read(busy.id);
    expect(counted.hitCount).toBe(120);
    expect(counted.lastHitAt).toBe(lastAt);

    for (const sort of ['hits', 'lastHitAt'] as const) {
      const res = await h.app.inject({
        method: 'GET',
        url: `${BASE}/rules?channelId=${channel.id}&q=${encodeURIComponent(tag)}&sort=${sort}&order=desc&limit=50`,
        cookies: ADMIN,
      });
      expect(res.statusCode, res.body).toBe(200);
      const ids = (res.json() as { data: Array<{ id: string }> }).data.map((r) => r.id);
      expect(ids.indexOf(busy.id), sort).toBeLessThan(ids.indexOf(quiet.id));
    }

    // The counters are telemetry, not an edit: the version an operator opened the rule at still saves.
    expect(counted.version).toBe(busy.version);
    const saved = await h.app.inject({
      method: 'PATCH',
      url: `${BASE}/rules/${busy.id}`,
      cookies: ADMIN,
      payload: { ...ruleBody(`/busy-${tag}`), statusCode: 302, expectedVersion: busy.version },
    });
    expect(saved.statusCode, saved.body).toBe(200);
    expect((saved.json() as { data: { version: number; hitCount: number } }).data).toMatchObject({ version: busy.version + 1, hitCount: 120 });
  });
});
