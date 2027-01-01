import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { compiledRedirectMapSchema, urlRedirectChannelStatusListResponseSchema } from '@endora-commerce/contracts';
import { withModuleOff } from '../../helpers/off-state.js';
import { setChannelAnonymousAccess } from '../../helpers/sales-channel-access.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';

/**
 * `specs/213-url-redirects/` T037 — `GET /api/v1/storefront/url-redirects/map`
 * (`contracts/storefront-map.md` §1, §2; ruling OQ-6 as amended) and the admin channel status
 * `GET /api/v1/admin/url-redirects/channels` (admin-api.md §4).
 */

const ADMIN = { b2b_session: 'stub-admin-session' };
const BASE = '/api/v1/admin/url-redirects';
const MAP = '/api/v1/storefront/url-redirects/map';

describe('url_redirects storefront map (213 T037)', () => {
  let h: BackendServerHandle;
  const tag = randomUUID().slice(0, 8);
  const open = { id: randomUUID(), code: `urm-open-${tag}` };
  const closed = { id: randomUUID(), code: `urm-closed-${tag}` };
  const empty = { id: randomUUID(), code: `urm-empty-${tag}` };
  let openRuleId: string;
  let closedRuleId: string;
  const sql = (text: string, params: unknown[] = []) => h.em().getConnection().execute(text, params);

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

  const getMap = (code: string, headers: Record<string, string> = {}) =>
    h.app.inject({ method: 'GET', url: MAP, headers: { 'x-sales-channel': code, ...headers } });

  beforeAll(async () => {
    h = await setupBackendServer();
    for (const channel of [open, closed, empty]) {
      await sql(
        `insert into sales_channels (id, code, name, default_language, languages, currencies, default_currency, active, created_at, updated_at)
         values (?, ?, '{"en-US":"213 map"}'::jsonb, 'en-US', '["en-US"]'::jsonb, '["PLN"]'::jsonb, 'PLN', true, now(), now())`,
        [channel.id, channel.code],
      );
    }
    await setChannelAnonymousAccess(h, closed.code, false);
    openRuleId = await createRule(open.id, `/open-old-${tag}`);
    closedRuleId = await createRule(closed.id, `/closed-old-${tag}`);
  });

  afterAll(async () => {
    if (h) {
      await sql(`delete from url_redirect_rules where source_display like ?`, [`%${tag}%`]);
      await sql(`delete from url_redirect_channel_states where sales_channel_id in (?, ?, ?)`, [open.id, closed.id, empty.id]);
      await sql(`delete from sales_channels where id in (?, ?, ?)`, [open.id, closed.id, empty.id]);
      await teardownBackendServer(h);
    }
  });

  it('answers the request channel map with its ETag, no-cache and Vary, and 304 for a matching If-None-Match', async () => {
    const res = await getMap(open.code);
    expect(res.statusCode, res.body).toBe(200);
    const map = compiledRedirectMapSchema.parse(res.json().data);
    expect(map.channelId).toBe(open.id);
    expect(map.rules.id).toContain(openRuleId);
    expect(res.headers['etag']).toBe(`"${open.id}.${map.revision}"`);
    expect(res.headers['cache-control']).toBe('no-cache');
    expect(String(res.headers['vary']).toLowerCase()).toContain('x-sales-channel');

    const again = await getMap(open.code, { 'if-none-match': String(res.headers['etag']) });
    expect(again.statusCode).toBe(304);
    expect(again.body).toBe('');
  });

  it('answers a channel with no rules the empty map', async () => {
    const map = compiledRedirectMapSchema.parse((await getMap(empty.code)).json().data);
    expect(map.rules.id).toEqual([]);
    expect(map.targets).toEqual([]);
    expect(map.exact).toEqual({});
  });

  it('answers a closed channel the empty map, equal apart from channelId to a channel with no rules, its ETag unmoved by a new rule', async () => {
    const closedRes = await getMap(closed.code);
    expect(closedRes.statusCode, closedRes.body).toBe(200);
    const emptyRes = await getMap(empty.code);
    const closedMap = closedRes.json().data as Record<string, unknown>;
    const emptyMap = emptyRes.json().data as Record<string, unknown>;
    expect({ ...closedMap, channelId: '' }).toEqual({ ...emptyMap, channelId: '' });
    expect(closedRes.body).not.toContain(closedRuleId);
    expect(closedRes.body).not.toContain(`closed-old-${tag}`);

    await createRule(closed.id, `/closed-another-${tag}`);
    const after = await getMap(closed.code);
    expect(after.headers['etag']).toBe(closedRes.headers['etag']);
    expect(after.body).toBe(closedRes.body);
  });

  it("never puts one channel's rule in another channel's map", async () => {
    for (const code of [closed.code, empty.code]) {
      const body = (await getMap(code)).body;
      expect(body).not.toContain(openRuleId);
      expect(body).not.toContain(`open-old-${tag}`);
    }
  });

  it('serves a new public rule under a new revision', async () => {
    const before = compiledRedirectMapSchema.parse((await getMap(open.code)).json().data);
    const added = await createRule(open.id, `/open-new-${tag}`);
    const after = compiledRedirectMapSchema.parse((await getMap(open.code)).json().data);
    expect(after.rules.id).toContain(added);
    expect(after.revision).toBe(before.revision + 1);
  });

  it('lists each channel status for an administrator', async () => {
    await getMap(open.code);
    const res = await h.app.inject({ method: 'GET', url: `${BASE}/channels`, cookies: ADMIN });
    expect(res.statusCode, res.body).toBe(200);
    const rows = urlRedirectChannelStatusListResponseSchema.parse(res.json()).data as unknown as Array<Record<string, unknown>>;
    const row = rows.find((r) => r['salesChannelId'] === open.id);
    expect(row).toMatchObject({
      code: open.code,
      name: { 'en-US': '213 map' },
      active: true,
      anonymousAccess: true,
      ruleCount: expect.any(Number),
      exactCount: expect.any(Number),
      warnings: expect.any(Array),
      limits: { rules: { used: expect.any(Number), max: 100_000 }, patterns: { used: 0, max: 1_000 } },
    });
    expect(row?.['revision']).toEqual(expect.any(Number));
    expect(rows.find((r) => r['salesChannelId'] === closed.id)).toMatchObject({ anonymousAccess: false });
    const anonymous = await h.app.inject({ method: 'GET', url: `${BASE}/channels` });
    expect(anonymous.statusCode).toBe(401);
  });

  it('names each rule warning by its source as written and its language (designer review S12)', async () => {
    const res = await h.app.inject({
      method: 'POST',
      url: `${BASE}/rules`,
      cookies: ADMIN,
      payload: {
        salesChannelId: open.id,
        languageCode: 'en-US',
        matchType: 'exact',
        source: `/Warned-${tag}/`,
        target: { kind: 'path', path: `/to-${tag}` },
        enabled: false,
      },
    });
    expect(res.statusCode, res.body).toBe(201);
    const ruleId = (res.json() as { data: { id: string } }).data.id;
    await h.container.resolve<{ compile(channelId: string): Promise<unknown> }>('urlRedirectCompileService').compile(open.id);
    const status = await h.app.inject({ method: 'GET', url: `${BASE}/channels`, cookies: ADMIN });
    expect(status.statusCode, status.body).toBe(200);
    const row = urlRedirectChannelStatusListResponseSchema.parse(status.json()).data.find((r) => r.salesChannelId === open.id);
    expect(row?.warnings).toContainEqual({ ruleId, code: 'disabled', sourceDisplay: `/Warned-${tag}/`, languageCode: 'en-US' });
    for (const warning of row?.warnings ?? []) {
      expect(warning).toHaveProperty('sourceDisplay');
      expect(warning).toHaveProperty('languageCode');
    }
  });

  it('shows a compile that failed for good until one succeeds, also on a channel never compiled (T150)', async () => {
    const service = h.container.resolve<{
      compile(channelId: string): Promise<unknown>;
      recordFailure(channelId: string, at: Date): Promise<Date>;
      failedChannels(): Promise<string[]>;
    }>('urlRedirectCompileService');
    const statusOf = async (channelId: string) => {
      const res = await h.app.inject({ method: 'GET', url: `${BASE}/channels`, cookies: ADMIN });
      expect(res.statusCode, res.body).toBe(200);
      return urlRedirectChannelStatusListResponseSchema.parse(res.json()).data.find((r) => r.salesChannelId === channelId);
    };
    const at = new Date('2026-12-26T10:00:00.000Z');

    await service.compile(open.id);
    const before = await statusOf(open.id);
    expect(before?.failedSince).toBeNull();
    await service.recordFailure(open.id, at);
    expect(await statusOf(open.id)).toEqual({ ...before, failedSince: at.toISOString() });
    // A later failure keeps the time of the first.
    expect(await service.recordFailure(open.id, new Date('2026-12-26T10:15:00.000Z'))).toEqual(at);
    expect((await statusOf(open.id))?.failedSince).toBe(at.toISOString());
    expect(await service.failedChannels()).toContain(open.id);
    await service.compile(open.id);
    expect((await statusOf(open.id))?.failedSince).toBeNull();
    expect(await service.failedChannels()).not.toContain(open.id);

    await h.em().execute(`delete from url_redirect_channel_states where sales_channel_id = ?`, [empty.id]);
    await service.recordFailure(empty.id, at);
    expect(await statusOf(empty.id)).toMatchObject({ revision: null, compiledAt: null, failedSince: at.toISOString() });
    await service.compile(empty.id);
    expect(await statusOf(empty.id)).toMatchObject({ revision: 1, failedSince: null });

    // A channel deleted meanwhile keeps nothing.
    const gone = '00000000-0000-4000-8000-00000000dead';
    await service.recordFailure(gone, at);
    expect(await service.failedChannels()).not.toContain(gone);
  });

  it('answers 503 MODULE_DISABLED while the module is off', async () => {
    await withModuleOff('url_redirects', 'deactivated', async () => {
      const res = await getMap(open.code);
      expect(res.statusCode).toBe(503);
      expect(res.json().error.code).toBe('MODULE_DISABLED');
    });
    expect((await getMap(open.code)).statusCode).toBe(200);
  });
});
