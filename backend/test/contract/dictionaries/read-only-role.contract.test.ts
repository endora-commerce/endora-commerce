import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { ADMIN_COOKIES } from '../../helpers/test-actors.js';
import { ensureAdminWithRole } from '../../helpers/admin-search-fixtures.js';

/**
 * Issue #3238 — `dictionary.read` reads the dictionary registry; `dictionary.write`
 * keeps every write, the cache invalidation included, and still reads.
 *
 * The route list is the one Fastify built (the OpenAPI document), filtered to
 * `/api/v1/admin/dictionary/`, so a route added later fails here until it is in
 * {@link REQUESTS} with the request that exercises it. The table is two-way: an
 * entry naming no mounted route fails too.
 *
 * Three custom roles: `dictionary.read` alone, `dictionary.write` alone, and a
 * role holding neither. Every write is sent with a body or a code that cannot
 * change anything (an unknown entry, an invalid body), so the writer's answer is
 * a refusal of the input or the entry, never a 401/403, and nothing shared is
 * modified. The cache invalidation is harmless and is sent as is.
 */

const PREFIX = '/api/v1/admin/dictionary/';
const UNKNOWN = 'Q9';

/** Each mounted route, keyed `METHOD /pattern`, and the concrete request that exercises it. */
const REQUESTS: Readonly<Record<string, { url: string; payload?: Record<string, unknown> }>> = {
  'GET /api/v1/admin/dictionary/audit/orphans': { url: `${PREFIX}audit/orphans` },
  'GET /api/v1/admin/dictionary/countries': { url: `${PREFIX}countries?pageSize=5` },
  'GET /api/v1/admin/dictionary/currencies': { url: `${PREFIX}currencies?pageSize=5` },
  'GET /api/v1/admin/dictionary/languages': { url: `${PREFIX}languages?pageSize=5` },
  'GET /api/v1/admin/dictionary/translations/:entryType': { url: `${PREFIX}translations/country` },
  'GET /api/v1/admin/dictionary/translations/:entryType/:entryCode': { url: `${PREFIX}translations/country/PL` },
  'POST /api/v1/admin/dictionary/cache/invalidate': { url: `${PREFIX}cache/invalidate` },
  'POST /api/v1/admin/dictionary/countries': { url: `${PREFIX}countries`, payload: { nonsense: true } },
  'PUT /api/v1/admin/dictionary/countries/:code': { url: `${PREFIX}countries/${UNKNOWN}`, payload: { label: 'x' } },
  'POST /api/v1/admin/dictionary/countries/:code/default': { url: `${PREFIX}countries/${UNKNOWN}/default` },
  'DELETE /api/v1/admin/dictionary/countries/:code': { url: `${PREFIX}countries/${UNKNOWN}` },
  'POST /api/v1/admin/dictionary/currencies': { url: `${PREFIX}currencies`, payload: { nonsense: true } },
  'PUT /api/v1/admin/dictionary/currencies/:code': { url: `${PREFIX}currencies/QQQ`, payload: { label: 'x' } },
  'POST /api/v1/admin/dictionary/currencies/:code/default': { url: `${PREFIX}currencies/QQQ/default` },
  'DELETE /api/v1/admin/dictionary/currencies/:code': { url: `${PREFIX}currencies/QQQ` },
  'POST /api/v1/admin/dictionary/languages': { url: `${PREFIX}languages`, payload: { nonsense: true } },
  'PUT /api/v1/admin/dictionary/languages/:code': { url: `${PREFIX}languages/qq-QQ`, payload: { label: 'x' } },
  'POST /api/v1/admin/dictionary/languages/:code/default': { url: `${PREFIX}languages/qq-QQ/default` },
  'DELETE /api/v1/admin/dictionary/languages/:code': { url: `${PREFIX}languages/qq-QQ` },
  'PUT /api/v1/admin/dictionary/translations/:entryType/:entryCode/:languageCode': {
    url: `${PREFIX}translations/country/PL/pl-PL`,
    payload: { nonsense: true },
  },
  'DELETE /api/v1/admin/dictionary/translations/:entryType/:entryCode/:languageCode': {
    url: `${PREFIX}translations/country/${UNKNOWN}/qq-QQ`,
  },
  'PUT /api/v1/admin/dictionary/languages/:languageCode/countries/:countryCode': {
    url: `${PREFIX}languages/qq-QQ/countries/${UNKNOWN}`,
    payload: { isPrimary: 'not-a-boolean' },
  },
  'DELETE /api/v1/admin/dictionary/languages/:languageCode/countries/:countryCode': {
    url: `${PREFIX}languages/qq-QQ/countries/${UNKNOWN}`,
  },
};

describe('dictionaries — the read-only role (issue #3238)', () => {
  let h: BackendServerHandle;
  const stamp = randomUUID().slice(0, 8);
  const READ = { b2b_session: `stub-3238-dict-read-${stamp}` };
  const WRITE = { b2b_session: `stub-3238-dict-write-${stamp}` };
  const NONE = { b2b_session: `stub-3238-dict-none-${stamp}` };
  const ADMIN = { b2b_session: 'stub-admin-session' };
  let mounted: Array<{ key: string; method: string }> = [];

  beforeAll(async () => {
    h = await setupBackendServer();
    const roles: Array<[Record<string, string>, string, string[]]> = [
      [READ, `dict_3238_read_${stamp}`, ['dictionary.read']],
      [WRITE, `dict_3238_write_${stamp}`, ['dictionary.write']],
      [NONE, `dict_3238_none_${stamp}`, ['sales_channels:read']],
    ];
    for (const [cookies, roleCode, permissions] of roles) {
      const adminUserId = randomUUID();
      await ensureAdminWithRole(h, adminUserId, roleCode, permissions);
      ADMIN_COOKIES[cookies['b2b_session']!] = { adminUserId };
    }
    const document = (await h.app.inject({ method: 'GET', url: '/api/v1/_openapi.json', cookies: ADMIN })).json() as {
      paths: Record<string, Record<string, unknown>>;
    };
    for (const [path, methods] of Object.entries(document.paths)) {
      if (!path.startsWith(PREFIX)) continue;
      const colon = path.replace(/\{([^}]+)\}/g, ':$1');
      for (const method of Object.keys(methods)) {
        if (method === 'head' || method === 'options') continue;
        mounted.push({ key: `${method.toUpperCase()} ${colon}`, method: method.toUpperCase() });
      }
    }
    mounted = mounted.sort((a, b) => a.key.localeCompare(b.key));
  });

  afterAll(async () => {
    for (const cookies of [READ, WRITE, NONE]) delete ADMIN_COOKIES[cookies['b2b_session']!];
    await teardownBackendServer(h);
  });

  const send = (key: string, cookies: Record<string, string>) => {
    const request = REQUESTS[key]!;
    const method = key.split(' ')[0] as 'GET' | 'POST' | 'PUT' | 'DELETE';
    return h.app.inject({
      method,
      url: request.url,
      cookies,
      ...(request.payload === undefined ? {} : { payload: request.payload }),
    });
  };

  it('every mounted dictionary admin route has a request here, and every request names a mounted route', () => {
    expect(mounted.map((route) => route.key)).toEqual(Object.keys(REQUESTS).sort());
    expect(mounted.filter((route) => route.method === 'GET')).toHaveLength(6);
    expect(mounted.filter((route) => route.method !== 'GET')).toHaveLength(17);
  });

  it('answers every GET to dictionary.read alone, and refuses a role holding neither code', async () => {
    for (const { key } of mounted.filter((route) => route.method === 'GET')) {
      const read = await send(key, READ);
      expect(read.statusCode, `${key}: ${read.body}`).toBe(200);
      expect((await send(key, NONE)).statusCode, key).toBe(403);
    }
  });

  it('refuses every write to dictionary.read alone, ahead of validation', async () => {
    for (const { key } of mounted.filter((route) => route.method !== 'GET')) {
      const res = await send(key, READ);
      expect(res.statusCode, `${key}: ${res.body}`).toBe(403);
      expect((res.json() as { error: { code: string } }).error.code, key).toBe('FORBIDDEN');
    }
  });

  it('answers every route to dictionary.write alone as before: GETs read, writes reach their handler', async () => {
    for (const { key, method } of mounted) {
      const res = await send(key, WRITE);
      if (method === 'GET') expect(res.statusCode, `${key}: ${res.body}`).toBe(200);
      else {
        expect(res.statusCode, `${key}: ${res.body}`).not.toBe(401);
        expect(res.statusCode, `${key}: ${res.body}`).not.toBe(403);
        expect(res.statusCode, `${key}: ${res.body}`).toBeLessThan(500);
      }
    }
  });
});
