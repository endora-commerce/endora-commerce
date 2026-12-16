import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { withModuleOff } from '../../helpers/off-state.js';
import { systemDefaultSalesChannelId } from '../../helpers/sales-channel-fixtures.js';
import { TEST_CUSTOMER_ID, TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';
import { ADMIN, call, clearConfiguration, forgetTestRoles, roleWith, type TestRole } from '../product_visibility_rules/fixtures.js';

const KEYS = '/api/v1/admin/api-keys';
const MODULE = 'product_visibility_rules';
const NAME_PREFIX = 'pvr-9a3-';

const SENTENCE = {
  en: 'Your role has limited product visibility, so it cannot create API keys. Ask an administrator with full product visibility.',
  pl: 'Twoja rola ma ograniczoną widoczność produktów, więc nie może tworzyć kluczy API. Poproś administratora z pełną widocznością produktów.',
} as const;
const DETAILS = { reason: 'product_visibility_restricted', code: 'product_visibility_restricted_api_key_create' } as const;

/**
 * Spec 202 T122 (FR-098, FR-100, P2, D7; US5-1, US5-2, US5-4, US5-5, US5-6; TM-17) — an
 * administrator whose role is mapped to a product visibility category, or fail-closed, cannot create
 * an API key: a key acts with the system scope and would carry them past the order and quote line
 * checks. The answer is `403 FORBIDDEN` with exactly `{ reason, code }` in `details` and the FR-100
 * sentence in the caller's language; it names no category and is the same whatever binding the body
 * names. Unrestricted administrators, and every administrator while the module is off, create keys
 * as today. Keys already issued keep working; listing and revoking are unchanged.
 */
describe('API key create — refused for a restricted administrator (spec 202, T122)', () => {
  let h: BackendServerHandle;
  let channelId: string;
  let categoryId: string;
  let categoryName: string;
  let domestic: TestRole;
  let failClosed: TestRole;

  const sql = <T>(query: string, params: unknown[] = []) => h.em().getConnection().execute<T[]>(query, params);
  const create = async (cookies: Record<string, string>, body: Record<string, unknown> = {}) => {
    const res = await h.app.inject({
      method: 'POST',
      url: KEYS,
      cookies,
      payload: { name: `${NAME_PREFIX}${randomUUID().slice(0, 8)}`, scopes: ['catalog:read'], ...body },
    });
    return { status: res.statusCode, raw: res.body, body: res.body ? res.json() : null, headers: res.headers };
  };
  /** An administrator's answers are in their stored language (D-132), not the browser's. */
  const speaking = async <T>(role: TestRole, language: 'en' | 'pl', work: () => Promise<T>): Promise<T> => {
    await sql(`update "admin_users" set "preferred_language" = ? where "id" = ?`, [language, role.adminUserId]);
    try {
      return await work();
    } finally {
      await sql(`update "admin_users" set "preferred_language" = null where "id" = ?`, [role.adminUserId]);
    }
  };
  /** The answer without its per-request id, which every envelope carries. */
  const sameAnswer = (raw: string) => {
    const parsed = JSON.parse(raw) as { error: Record<string, unknown> };
    delete parsed.error['requestId'];
    return JSON.stringify(parsed);
  };
  const keyCount = async () =>
    (await sql<{ n: number }>(`select count(*)::int as n from "api_keys" where "name" like ?`, [`${NAME_PREFIX}%`]))[0]!.n;
  const map = async (role: TestRole, target: { kind: 'category'; categoryId: string } | { kind: 'unrestricted' } | null) => {
    const res = await call(h, 'PUT', `/role-mappings/${role.roleId}`, { payload: { target } });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
  };
  const expectRefused = (res: { status: number; raw: string; body: any }, language: 'en' | 'pl' = 'en') => { // eslint-disable-line @typescript-eslint/no-explicit-any -- the envelope as the route answers it
    expect(res.status, res.raw).toBe(403);
    expect(res.body.error.code).toBe('FORBIDDEN');
    expect(res.body.error.details).toEqual(DETAILS);
    expect(res.body.error.message).toBe(SENTENCE[language]);
    expect(res.raw).not.toContain('bearerToken');
    expect(res.raw).not.toContain(categoryName);
    expect(res.raw).not.toContain(categoryId);
  };

  beforeAll(async () => {
    h = await setupBackendServer();
    channelId = await systemDefaultSalesChannelId(h.em());
    await clearConfiguration(h);
    categoryName = `Domestic 9a-3 ${randomUUID().slice(0, 8)}`;
    const category = await call(h, 'POST', '/categories', {
      payload: { name: categoryName, conditions: [{ currencyCode: 'EUR', threshold: 'gt_zero' }] },
    });
    expect(category.status, JSON.stringify(category.body)).toBe(201);
    categoryId = category.body.data.id;
    domestic = await roleWith(h, ['integrations:manage', 'orders:write', 'catalog:read'], 'pvr_key_dom');
    await map(domestic, { kind: 'category', categoryId });
    failClosed = await roleWith(h, ['integrations:manage', 'catalog:read', 'orders:write', 'rfqs:handle'], 'pvr_key_fc');
  }, 5 * 60_000);

  afterAll(async () => {
    if (h) {
      await sql(`delete from "api_keys" where "name" like ?`, [`${NAME_PREFIX}%`]);
      await clearConfiguration(h);
      forgetTestRoles();
      await teardownBackendServer(h);
    }
  });

  describe('refused (US5-1, US5-2)', () => {
    it.each([
      ['a role mapped to a category', () => domestic],
      ['a fail-closed role', () => failClosed],
    ])('%s: 403 FORBIDDEN with the reason, no key and no token', async (_name, role) => {
      const before = await keyCount();
      expectRefused(await create(role().cookies));
      expect(await keyCount()).toBe(before);
    });

    it('answers in the caller’s language (FR-100, P1)', async () => {
      expectRefused(await speaking(domestic, 'pl', () => create(domestic.cookies)), 'pl');
      expectRefused(await speaking(failClosed, 'pl', () => create(failClosed.cookies)), 'pl');
      expectRefused(await speaking(domestic, 'en', () => create(domestic.cookies)), 'en');
    });

    it('answers byte for byte the same whatever binding the body names (P2)', async () => {
      const existing = await create(domestic.cookies, {
        name: `${NAME_PREFIX}same`,
        scopes: ['orders:write'],
        binding: { organizationId: TEST_ORGANIZATION_ID, salesChannelId: channelId, customerAccountId: TEST_CUSTOMER_ID },
      });
      const unknown = await create(domestic.cookies, {
        name: `${NAME_PREFIX}same`,
        scopes: ['orders:write'],
        binding: { organizationId: randomUUID(), salesChannelId: randomUUID(), customerAccountId: randomUUID() },
      });
      const none = await create(domestic.cookies, { name: `${NAME_PREFIX}same` });
      const outOfCeiling = await create(domestic.cookies, { name: `${NAME_PREFIX}same`, scopes: ['catalog:write'] });
      expectRefused(existing);
      for (const other of [unknown, none, outOfCeiling]) {
        expect(other.status).toBe(existing.status);
        expect(sameAnswer(other.raw)).toBe(sameAnswer(existing.raw));
        expect(other.headers['set-cookie']).toEqual(existing.headers['set-cookie']);
      }
    });

    it('applies from the next request after the role is mapped (FR-100, FR-060)', async () => {
      const role = await roleWith(h, ['integrations:manage', 'catalog:read'], 'pvr_key_next');
      expect((await create(role.cookies)).status).toBe(201);
      await map(role, { kind: 'category', categoryId });
      expectRefused(await create(role.cookies));
      await map(role, null);
    });

    it('lists and revokes keys as today (FR-098)', async () => {
      const issued = await create(ADMIN);
      expect(issued.status, issued.raw).toBe(201);
      const list = await h.app.inject({ method: 'GET', url: KEYS, cookies: domestic.cookies });
      expect(list.statusCode, list.body).toBe(200);
      expect((list.json().data as Array<{ id: string }>).some((k) => k.id === issued.body.data.apiKey.id)).toBe(true);
      const revoked = await h.app.inject({ method: 'DELETE', url: `${KEYS}/${issued.body.data.apiKey.id}`, cookies: domestic.cookies });
      expect(revoked.statusCode, revoked.body).toBe(204);
    });
  });

  describe('unrestricted administrators create as today (US5-4, regression pins)', () => {
    it('the platform administrator', async () => {
      expect((await create(ADMIN)).status).toBe(201);
    });

    it('a role holding a self-lifting permission', async () => {
      const role = await roleWith(h, ['integrations:manage', 'catalog:read', 'rfqs:handle', 'admin_users:manage'], 'pvr_key_lift');
      expect((await create(role.cookies)).status).toBe(201);
    });

    it('a role mapped to unrestricted', async () => {
      const role = await roleWith(h, ['integrations:manage', 'catalog:read', 'rfqs:handle'], 'pvr_key_unr');
      await map(role, { kind: 'unrestricted' });
      expect((await create(role.cookies)).status).toBe(201);
    });

    it('an unmapped role without rfqs:handle', async () => {
      const role = await roleWith(h, ['integrations:manage', 'catalog:read'], 'pvr_key_plain');
      expect((await create(role.cookies)).status).toBe(201);
    });
  });

  describe('module off (US5-5, regression pins)', () => {
    it.each(['deactivated', 'platform-unavailable'] as const)('%s: the domestic and fail-closed roles create keys', async (axis) => {
      await withModuleOff(MODULE, axis, async () => {
        expect((await create(domestic.cookies)).status).toBe(201);
        expect((await create(failClosed.cookies)).status).toBe(201);
      });
    });
  });

  it('a key issued before the role was mapped keeps authenticating with its scopes (US5-6, D7, regression pin)', async () => {
    const role = await roleWith(h, ['integrations:manage', 'catalog:read'], 'pvr_key_d7');
    const issued = await create(role.cookies);
    expect(issued.status, issued.raw).toBe(201);
    await map(role, { kind: 'category', categoryId });
    const used = await h.app.inject({
      method: 'GET',
      url: '/api/v1/catalog/attribute-sets',
      headers: { authorization: `Bearer ${issued.body.data.bearerToken}` },
    });
    expect(used.statusCode, used.body).toBe(200);
    expect((await sql<{ status: string }>(`select "status" from "api_keys" where "id" = ?`, [issued.body.data.apiKey.id]))[0]!.status).toBe('active');
    await map(role, null);
  });
});
