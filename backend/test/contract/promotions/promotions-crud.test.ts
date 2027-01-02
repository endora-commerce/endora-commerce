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

  // Issue #3990 — every promotion stands in exactly one status, and the filter agrees with the row.
  it('says where each promotion stands, and filters the list by it', async () => {
    const [past, future] = ['2020-01-01T00:00:00.000Z', '2999-01-01T00:00:00.000Z'];
    const rows = {
      scheduled: [{ validFrom: future }],
      active: [{}, { validFrom: past }, { validUntil: future }, { validFrom: past, validUntil: future }],
      ended: [{ validUntil: past }],
      off: [{ isActive: false }, { isActive: false, validUntil: past }, { isActive: false, validFrom: future }],
    };
    const expected: Record<string, string[]> = {};
    for (const [status, payloads] of Object.entries(rows)) {
      expected[status] = [];
      for (const [n, payload] of payloads.entries()) {
        const name = `${status} ${n}`;
        expected[status].push(name);
        const res = await h.app.inject({
          method: 'POST',
          url: '/api/v1/admin/promotions',
          cookies: adminCookie,
          payload: { name, action: { type: 'percentage_off_cart', percent: 10 }, ...payload },
        });
        expect(res.statusCode, res.body).toBe(201);
        expect((res.json() as { data: { status: string } }).data.status, name).toBe(status);
      }
    }
    for (const [status, names] of Object.entries(expected)) {
      const res = await h.app.inject({
        method: 'GET',
        url: `/api/v1/admin/promotions?page=1&pageSize=20&status=${status}`,
        cookies: adminCookie,
      });
      const body = res.json() as { data: Array<{ name: string; status: string }>; meta: { total: number } };
      expect(body.data.map((row) => row.name)).toEqual(names);
      expect(body.data.every((row) => row.status === status)).toBe(true);
      expect(body.meta.total).toBe(names.length);
    }
    const unknown = await h.app.inject({ method: 'GET', url: '/api/v1/admin/promotions?status=gone', cookies: adminCookie });
    expect(unknown.statusCode).toBe(400);
  });

  // Issue #3990 — a minimum could be set and never removed.
  it('a field left out keeps the stored value, and null clears it', async () => {
    const limits = {
      minCartSubtotal: 100,
      validFrom: '2026-07-01T00:00:00.000Z',
      validUntil: '2026-08-01T00:00:00.000Z',
      organizationId: '00000000-0000-4000-8000-0000000000a1',
      customerGroupId: '00000000-0000-4000-8000-0000000000a2',
      productId: '00000000-0000-4000-8000-0000000000a3',
      categoryId: '00000000-0000-4000-8000-0000000000a4',
      criteria: [{ type: 'product', productIds: ['00000000-0000-4000-8000-0000000000a5'] }],
    };
    const created = await h.app.inject({
      method: 'POST',
      url: '/api/v1/admin/promotions',
      cookies: adminCookie,
      payload: { name: 'Limited', action: { type: 'percentage_off_cart', percent: 10 }, ...limits },
    });
    expect(created.statusCode, created.body).toBe(201);
    const { id } = (created.json() as { data: { id: string } }).data;
    const put = async (payload: Record<string, unknown>): Promise<Record<string, unknown>> => {
      const res = await h.app.inject({
        method: 'PUT',
        url: `/api/v1/admin/promotions/${id}`,
        cookies: adminCookie,
        payload: { name: 'Limited', ...payload },
      });
      expect(res.statusCode, res.body).toBe(200);
      return (res.json() as { data: Record<string, unknown> }).data;
    };
    expect(await put({})).toMatchObject(limits);
    const cleared = { ...Object.fromEntries(Object.keys(limits).map((key) => [key, null])), criteria: [] };
    expect(await put(cleared)).toMatchObject(cleared);
  });

  // Issue #4014 — creating with a taken code changed the promotion that has it.
  it('refuses a code another promotion has, on a create and on an edit, and changes nothing', async () => {
    const action = { type: 'percentage_off_cart', percent: 10 };
    const call = (method: 'POST' | 'PUT' | 'DELETE', path: string, payload?: Record<string, unknown>) =>
      h.app.inject({ method, url: `/api/v1/admin/promotions${path}`, cookies: adminCookie, ...(payload ? { payload } : {}) });
    const idOf = (res: { json(): unknown }): string => (res.json() as { data: { id: string } }).data.id;
    // Switched off: the code is held whatever the status.
    const first = await call('POST', '', { name: 'First', code: 'TAKEN', action, isActive: false });
    const second = idOf(await call('POST', '', { name: 'Second', action }));
    for (const refused of [
      await call('POST', '', { name: 'Third', code: 'TAKEN', action }),
      await call('PUT', `/${second}`, { name: 'Second', code: 'TAKEN' }),
    ]) {
      expect(refused.statusCode, refused.body).toBe(409);
      expect(refused.json()).toMatchObject({
        error: { code: 'PROMOTION_CODE_TAKEN', details: { promotionCode: 'TAKEN' }, message: expect.stringContaining('TAKEN') },
      });
    }
    const list = await h.app.inject({ method: 'GET', url: '/api/v1/admin/promotions', cookies: adminCookie });
    expect((list.json() as { data: Array<{ name: string; code: string | null }> }).data.map(({ name, code }) => [name, code])).toEqual([
      ['First', 'TAKEN'],
      ['Second', null],
    ]);

    // Another write takes the code after the check and before this one is written.
    for (const [method, path] of [['POST', ''], ['PUT', `/${second}`]] as const) {
      const code = `RACE-${method}`;
      let release = (): void => undefined;
      const held = new Promise<void>((resolve) => { release = resolve; });
      let inserted = (): void => undefined;
      const written = new Promise<void>((resolve) => { inserted = resolve; });
      const other = h.em().transactional(async (tx) => {
        await tx.execute(
          `insert into promotions (id, name, code, is_active, created_at, updated_at) values (gen_random_uuid(), ?, ?, true, now(), now())`,
          [`Holds ${code}`, code],
        );
        inserted();
        await held;
      });
      await written;
      const waiting = call(method, path, { name: 'Late', code, action });
      // The write waits for the other transaction at the unique index.
      for (;;) {
        const blocked = (await h.em().execute(
          `select 1 from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`,
        )) as unknown[];
        if (blocked.length > 0) break;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      release();
      await other;
      const late = await waiting;
      expect(late.statusCode, late.body).toBe(409);
      expect(late.json()).toMatchObject({ error: { code: 'PROMOTION_CODE_TAKEN', details: { promotionCode: code } } });
      await h.em().execute('delete from promotions where code = ?', [code]);
    }

    // Its own code, sent back, is not taken; a deleted promotion leaves its code free.
    expect((await call('PUT', `/${idOf(first)}`, { name: 'First', code: 'TAKEN' })).statusCode).toBe(200);
    await call('DELETE', `/${idOf(first)}`);
    expect((await call('POST', '', { name: 'Third', code: 'TAKEN', action })).statusCode).toBe(201);
  });

  it('refuses an end that is not after the start, also against the stored date', async () => {
    const write = (method: 'POST' | 'PUT', url: string, payload: Record<string, unknown>) =>
      h.app.inject({ method, url, cookies: adminCookie, payload: { name: 'Dated', ...payload } });
    const action = { type: 'percentage_off_cart', percent: 10 };
    const validFrom = '2026-07-01T00:00:00.000Z';
    const refused = await write('POST', '/api/v1/admin/promotions', { action, validFrom, validUntil: validFrom });
    expect(refused.statusCode, refused.body).toBe(400);
    expect(refused.body).toContain('ends_before_start');

    const created = await write('POST', '/api/v1/admin/promotions', { action, validFrom });
    const url = `/api/v1/admin/promotions/${(created.json() as { data: { id: string } }).data.id}`;
    expect((await write('PUT', url, { validUntil: '2026-06-01T00:00:00.000Z' })).statusCode).toBe(400);
    expect((await write('PUT', url, { validUntil: '2026-07-01T00:01:00.000Z' })).statusCode).toBe(200);

    // A promotion stored with its dates the wrong way round can still be renamed.
    await h.em().getConnection().execute(`update promotions set valid_until = '2026-01-01T00:00:00Z' where id = ?`, [url.split('/').at(-1)]);
    const untouched = { validFrom, validUntil: '2026-01-01T00:00:00.000Z' };
    expect((await write('PUT', url, { name: 'Renamed', ...untouched })).statusCode).toBe(200);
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
