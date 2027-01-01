import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  promotionListResponseSchema,
  promotionSchema,
} from '@endora-commerce/contracts';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { deepStrict, disagreements } from '../../helpers/strict-schema.js';

/** Strict copies: a key a promotions reply carries that the contract does not declare fails (issue #599 §6). */
const strictPromotion = deepStrict(promotionSchema);
const strictList = deepStrict(promotionListResponseSchema);

/**
 * Feature 045 / US1 — promotions CRUD contract: create an action-based
 * promotion with a typed rule, read it back, list the action catalogue, and
 * preview application against a cart snapshot.
 */
describe('Promotions CRUD (feature 045)', () => {
  let h: BackendServerHandle;
  const adminCookie = { b2b_session: 'stub-admin-session' };

  beforeAll(async () => {
    h = await setupBackendServer();
  });

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  beforeEach(async () => {
    await h.em().getConnection().execute('truncate table promotions cascade');
  });

  it('creates an action-based promotion with an inline rule', async () => {
    const res = await h.app.inject({
      method: 'POST',
      url: '/api/v1/admin/promotions',
      cookies: adminCookie,
      payload: {
        name: '10% over 500',
        priority: 5,
        action: { type: 'percentage_off_cart', percent: 10 },
        rule: { kind: 'condition', field: { kind: 'builtin', key: 'cartTotal' }, op: 'gte', values: [500] },
      },
    });
    expect(res.statusCode).toBe(201);
    const body = res.json() as { data: { id: string; action: unknown; rule: unknown; kind: null; priority: number } };
    expect(body.data.kind).toBeNull();
    expect(body.data.priority).toBe(5);
    expect(body.data.action).toEqual({ type: 'percentage_off_cart', percent: 10 });
    expect(body.data.rule).toMatchObject({ kind: 'condition' });
    expect(disagreements(strictPromotion, body.data)).toEqual([]);

    const get = await h.app.inject({
      method: 'GET',
      url: `/api/v1/admin/promotions/${body.data.id}`,
      cookies: adminCookie,
    });
    expect(get.statusCode).toBe(200);
    expect(disagreements(strictPromotion, (get.json() as { data: unknown }).data)).toEqual([]);

    const list = await h.app.inject({ method: 'GET', url: '/api/v1/admin/promotions', cookies: adminCookie });
    expect(list.statusCode).toBe(200);
    expect((list.json() as { data: unknown[] }).data).toHaveLength(1);
    expect(disagreements(strictList, list.json())).toEqual([]);
  });

  it('pages the list by name, with the total across every page (issue #1664)', async () => {
    for (const name of ['Charlie', 'Alpha', 'Bravo']) {
      const created = await h.app.inject({
        method: 'POST',
        url: '/api/v1/admin/promotions',
        cookies: adminCookie,
        payload: { name, action: { type: 'percentage_off_cart', percent: 5 } },
      });
      expect(created.statusCode).toBe(201);
    }
    const names = (body: unknown): string[] => (body as { data: Array<{ name: string }> }).data.map((p) => p.name);

    const first = await h.app.inject({ method: 'GET', url: '/api/v1/admin/promotions?page=1&pageSize=2', cookies: adminCookie });
    expect(first.statusCode).toBe(200);
    expect(names(first.json())).toEqual(['Alpha', 'Bravo']);
    expect((first.json() as { meta: unknown }).meta).toEqual({ page: 1, pageSize: 2, total: 3 });
    expect(disagreements(strictList, first.json())).toEqual([]);

    const second = await h.app.inject({ method: 'GET', url: '/api/v1/admin/promotions?page=2&pageSize=2', cookies: adminCookie });
    expect(names(second.json())).toEqual(['Charlie']);
    expect((second.json() as { meta: unknown }).meta).toEqual({ page: 2, pageSize: 2, total: 3 });

    // A caller naming no page size keeps the whole list, as the endpoint answered before.
    const whole = await h.app.inject({ method: 'GET', url: '/api/v1/admin/promotions', cookies: adminCookie });
    expect(names(whole.json())).toEqual(['Alpha', 'Bravo', 'Charlie']);
    expect((whole.json() as { meta: unknown }).meta).toEqual({ page: 1, pageSize: 3, total: 3 });

    const tooLarge = await h.app.inject({ method: 'GET', url: '/api/v1/admin/promotions?pageSize=500', cookies: adminCookie });
    expect(tooLarge.statusCode).toBe(400);
  });

  it('a legacy kind/value promotion is the published shape too', async () => {
    const res = await h.app.inject({
      method: 'POST',
      url: '/api/v1/admin/promotions',
      cookies: adminCookie,
      payload: { name: '5% legacy', kind: 'percentage_off', value: 5, minCartSubtotal: 100 },
    });
    expect(res.statusCode, res.body).toBe(201);
    const body = res.json() as { data: { kind: string; value: number; action: unknown } };
    expect(body.data.kind).toBe('percentage_off');
    expect(body.data.value).toBe(5);
    expect(body.data.action).toBeNull();
    expect(disagreements(strictPromotion, body.data)).toEqual([]);
  });

  describe('an edit that names no discount keeps the stored one', () => {
    /** What the panel sends for a promotion whose discount it cannot edit, and the operator only described. */
    const formBody = (row: { name: string; priority: number }): Record<string, unknown> => ({
      name: row.name,
      description: 'Only this is new',
      isActive: true,
      priority: row.priority,
      stopFurther: false,
      code: null,
      usageLimitGlobal: null,
      usageLimitPerOrganization: null,
      usageLimitPerCustomer: null,
    });
    const rowOf = async (id: string): Promise<Record<string, unknown>> => {
      const [row] = await h.em().getConnection().execute('select * from promotions where id = ?', [id]);
      const { updated_at: _at, description: _d, ...rest } = row as Record<string, unknown>;
      return rest;
    };
    const create = async (payload: Record<string, unknown>): Promise<string> => {
      const res = await h.app.inject({
        method: 'POST',
        url: '/api/v1/admin/promotions',
        cookies: adminCookie,
        payload: { name: 'Imported', ...payload },
      });
      expect(res.statusCode, res.body).toBe(201);
      return (res.json() as { data: { id: string } }).data.id;
    };
    const describeOnly = async (id: string): Promise<void> => {
      const before = await rowOf(id);
      const res = await h.app.inject({
        method: 'PUT',
        url: `/api/v1/admin/promotions/${id}`,
        cookies: adminCookie,
        payload: formBody(before as { name: string; priority: number }),
      });
      expect(res.statusCode, res.body).toBe(200);
      expect((res.json() as { data: { description: string } }).data.description).toBe('Only this is new');
      expect(await rowOf(id)).toEqual(before);
    };

    it.each([
      ['percent', { kind: 'percentage_off', value: 30 }],
      ['amount', { kind: 'amount_off', value: 12.5, currency: 'PLN', minCartSubtotal: 50 }],
      ['free delivery', { kind: 'free_delivery', value: 0 }],
      ['one product', { kind: 'percentage_off', value: 30, productId: '00000000-0000-4000-8000-00000000a001' }],
      ['one category', { kind: 'percentage_off', value: 30, categoryId: '00000000-0000-4000-8000-00000000a002' }],
    ])('%s', async (_name, payload) => {
      await describeOnly(await create(payload));
    });

    it('a linked saved rule', async () => {
      const rule = await h.app.inject({
        method: 'POST',
        url: '/api/v1/admin/promotion-rules',
        cookies: adminCookie,
        payload: {
          name: 'Big carts',
          definition: { kind: 'condition', field: { kind: 'builtin', key: 'cartTotal' }, op: 'gte', values: [500] },
        },
      });
      const ruleId = (rule.json() as { data: { id: string } }).data.id;
      const id = await create({ action: { type: 'percentage_off_cart', percent: 15 }, ruleId });
      await describeOnly(id);
      expect((await rowOf(id)).rule_id).toBe(ruleId);
    });

    it('an action type no present module registers', async () => {
      const id = await create({ kind: 'percentage_off', value: 5 });
      await h
        .em()
        .getConnection()
        .execute(
          `update promotions set kind = null, value = null, action_type = 'overlay_points', action_config = '{"points": 7}'::jsonb where id = ?`,
          [id],
        );
      await describeOnly(id);
    });
  });

  it('rejects a promotion with neither action nor legacy kind', async () => {
    const res = await h.app.inject({
      method: 'POST',
      url: '/api/v1/admin/promotions',
      cookies: adminCookie,
      payload: { name: 'invalid' },
    });
    expect(res.statusCode).toBe(400);
  });

  it('rejects providing both ruleId and rule (rule_source_conflict)', async () => {
    const res = await h.app.inject({
      method: 'POST',
      url: '/api/v1/admin/promotions',
      cookies: adminCookie,
      payload: {
        name: 'conflict',
        action: { type: 'free_delivery' },
        ruleId: '00000000-0000-4000-8000-0000000000ff',
        rule: { kind: 'all' },
      },
    });
    expect(res.statusCode).toBe(400);
  });

  it('lists the 10 built-in action types', async () => {
    const res = await h.app.inject({
      method: 'GET',
      url: '/api/v1/admin/promotions/action-types',
      cookies: adminCookie,
    });
    expect(res.statusCode).toBe(200);
    const body = res.json() as { data: { items: Array<{ type: string }> } };
    expect(body.data.items).toHaveLength(10);
    expect(body.data.items.map((i) => i.type)).toContain('percentage_off_cart');
  });

  it('previews application against a cart snapshot', async () => {
    await h.app.inject({
      method: 'POST',
      url: '/api/v1/admin/promotions',
      cookies: adminCookie,
      payload: {
        name: 'free ship',
        action: { type: 'free_delivery' },
        rule: { kind: 'all' },
      },
    });
    const res = await h.app.inject({
      method: 'POST',
      url: '/api/v1/admin/promotions/preview',
      cookies: adminCookie,
      payload: {
        organizationId: null,
        customerGroupId: null,
        currency: 'PLN',
        deliveryTotal: 25,
        lines: [
          { productId: '00000000-0000-4000-8000-000000000001', variantId: null, categoryIds: [], quantity: 1, unitPrice: { amount: 100, currency: 'PLN' } },
        ],
      },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json() as { data: { deliveryTotal: number; discountTotal: number } };
    expect(body.data.deliveryTotal).toBe(0);
    expect(body.data.discountTotal).toBe(25);
  });
});
