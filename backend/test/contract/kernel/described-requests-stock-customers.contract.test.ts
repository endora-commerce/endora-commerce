import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { AvailabilityNotification } from '../../helpers/package-entities.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';

/**
 * Issue #3744 — the stock, customer and address lists read their query field by field until they got a
 * schema. What a request was answered then, it is answered now: each line of {@link SAME} names two
 * requests with one answer. {@link REFUSED} are the ones that used to fail with a 500.
 */
const ADMIN = { b2b_session: 'stub-admin-session' };
const CUSTOMER = { b2b_session: 'stub-customer-session' };
const PRODUCT = '00000000-0000-4000-8000-000000000101';
const CUSTOMER_ID = '00000000-0000-4000-8000-0000000000a3';
const ORGANIZATION = '00000000-0000-4000-8000-0000000000aa';
const WAREHOUSE = '00000000-0000-4000-8000-00000000d017';
const OTHER = randomUUID();

const LEVELS = '/api/v1/admin/inventory/levels';
const LEGACY = '/api/v1/admin/inventory/legacy';
const WAITING = '/api/v1/admin/inventory/availability-notifications';
const WAREHOUSES = '/api/v1/admin/warehouses';
const CUSTOMERS = '/api/v1/admin/customers';
const CUSTOMER_ORDERS = `${CUSTOMERS}/${CUSTOMER_ID}/orders`;
const MY_ORDERS = '/api/v1/me/customer/orders';
const MY_ADDRESSES = '/api/v1/organizations/mine/addresses';
const IMPORT = '/api/v1/admin/inventory/import';

/** Every list: an empty, an unknown, a repeated, a fractional and an out-of-bounds value. */
const PAGED = (url: string, max: number, first: number): [string, string][] => [
  [`${url}?page=&pageSize=`, url],
  [`${url}?unknown=1`, url],
  [`${url}?page=-1`, `${url}?page=${first}`],
  [`${url}?page=2.9`, `${url}?page=2`],
  [`${url}?page=2abc`, `${url}?page=2`],
  [`${url}?page=2&page=5`, `${url}?page=2`],
  [`${url}?pageSize=1&pageSize=2`, `${url}?pageSize=1`],
  [`${url}?pageSize=-5`, `${url}?pageSize=1`],
  [`${url}?pageSize=9999`, `${url}?pageSize=${max}`],
];

const SAME: [string, string][] = [
  ...PAGED(LEVELS, 500, 0),
  ...PAGED(WAITING, 200, 0),
  ...PAGED(WAREHOUSES, 200, 0),
  ...[CUSTOMERS, CUSTOMER_ORDERS, MY_ORDERS].flatMap((url): [string, string][] => [
    ...PAGED(url, 100, 1),
    [`${url}?page=abc&pageSize=abc`, url],
    [`${url}?pageSize=0`, `${url}?pageSize=20`],
  ]),
  [`${LEVELS}?productId=&warehouseId=&q=%20`, LEVELS],
  [`${LEVELS}?productId={${PRODUCT.replaceAll('-', '')}}`, `${LEVELS}?productId=${PRODUCT}`],
  [`${LEVELS}?low=true`, `${LEVELS}?low=1`],
  [`${LEVELS}?low=yes&out=0`, LEVELS],
  [`${LEVELS}?low=1&low=1`, LEVELS],
  [`${LEGACY}?productId=`, LEGACY],
  [`${LEGACY}?limit=0`, `${LEGACY}?limit=1`],
  [`${LEGACY}?limit=1&limit=5`, `${LEGACY}?limit=1`],
  [`${LEGACY}?productId=${PRODUCT}&productId=${OTHER}`, `${LEGACY}?productId=${PRODUCT}`],
  [`${WAITING}?status=`, WAITING],
  [`${WAITING}?status=queued&status=cancelled`, WAITING],
  [`${WAITING}?productId=${PRODUCT}&productId=${OTHER}`, WAITING],
  [`${WAREHOUSES}?activeOnly=1`, WAREHOUSES],
  [`${WAREHOUSES}?withTotals=0`, WAREHOUSES],
  [`${CUSTOMERS}?q=&organizationId=&customerGroupId=&customFieldFilters=`, CUSTOMERS],
  [`${CUSTOMERS}?status=nope`, CUSTOMERS],
  [`${CUSTOMERS}?status=active&status=blocked`, CUSTOMERS],
  [`${CUSTOMERS}?organizationId=${ORGANIZATION}&organizationId=${OTHER}`, `${CUSTOMERS}?organizationId=${ORGANIZATION}`],
  [`${MY_ADDRESSES}?kind=`, MY_ADDRESSES],
  [`${MY_ADDRESSES}?kind=delivery&kind=billing`, MY_ADDRESSES],
];

const HUGE = '99999999999999999999';
const REFUSED = [
  ...[LEVELS, WAITING, WAREHOUSES, CUSTOMERS, CUSTOMER_ORDERS, MY_ORDERS].map((url) => `${url}?page=${HUGE}`),
  ...[LEVELS, WAITING, WAREHOUSES].map((url) => `${url}?pageSize=abc`),
  ...[LEVELS, WAITING, LEGACY].map((url) => `${url}?productId=nope`),
  `${LEVELS}?page=abc`,
  `${LEVELS}?productId=${PRODUCT}&productId=${OTHER}`,
  `${LEVELS}?warehouseId=nope`,
  `${LEVELS}?q=a&q=b`,
  `${LEGACY}?limit=`,
  `${LEGACY}?limit=abc`,
  `${CUSTOMERS}?q=a&q=b`,
  `${CUSTOMERS}?organizationId=nope`,
  `${CUSTOMERS}?customerGroupId=nope`,
];

describe('the stock, customer and address lists answer what they answered without a schema', () => {
  let h: BackendServerHandle;
  let seeded: string[] = [];

  const get = (url: string) =>
    h.app.inject({ url, cookies: url.startsWith('/api/v1/me/') || url.startsWith('/api/v1/organizations/') ? CUSTOMER : ADMIN });
  const importCsv = (query: string, payload: object) =>
    h.app.inject({ method: 'POST', url: `${IMPORT}${query}`, cookies: ADMIN, payload });

  beforeAll(async () => {
    h = await setupBackendServer();
    const em = h.em();
    const waiting = [
      em.create(AvailabilityNotification, { productId: PRODUCT, email: 'queued@example.test' }),
      em.create(AvailabilityNotification, { productId: OTHER, email: 'cancelled@example.test', status: 'cancelled' }),
    ];
    await em.persist(waiting).flush();
    seeded = waiting.map((row) => row.id);
  });

  afterAll(async () => {
    await h.em().nativeDelete(AvailabilityNotification, { id: { $in: seeded } });
    await teardownBackendServer(h);
  });

  it('has rows to tell two answers apart', async () => {
    const count = async (url: string) => {
      const { items, data } = (await get(url)).json<{ items?: unknown[]; data?: unknown[] }>();
      return (items ?? data)!.length;
    };
    expect(await count(WAITING)).toBe(2);
    expect(await count(`${WAITING}?status=queued`)).toBe(1);
    expect(await count(`${WAITING}?status=nope`)).toBe(0);
    expect(await count(`${WAITING}?productId=${PRODUCT}`)).toBe(1);
    expect(await count(CUSTOMERS)).toBeGreaterThan(1);
    expect(await count(MY_ADDRESSES)).toBe(2);
    expect(await count(`${MY_ADDRESSES}?kind=delivery`)).toBe(1);
    expect(await count(`${MY_ADDRESSES}?kind=nope`)).toBe(0);
  });

  it.each(SAME)('%s is %s', async (asked, same) => {
    const [one, other] = [await get(asked), await get(same)];
    expect(one.statusCode, one.body).toBe(200);
    expect(one.json()).toEqual(other.json());
  });

  it.each(REFUSED)('%s is refused, not a server error', async (url) => {
    const res = await get(url);
    expect(res.statusCode, res.body).toBe(400);
    expect(res.json<{ error: { code: string } }>().error.code).toBe('VALIDATION_FAILED');
  });

  it.each([WAITING, WAREHOUSES])('%s takes an unreadable page for the first one', async (url) => {
    const res = await get(`${url}?page=abc`);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual((await get(url)).json());
  });

  it('the API description lists what each of them accepts', async () => {
    type Operation = { parameters?: { name: string; in: string; required: boolean }[]; requestBody?: object; 'x-request-described'?: false };
    const { paths } = (await get('/api/v1/_openapi.json')).json<{ paths: Record<string, Record<string, Operation>> }>();
    const query = (path: string, method = 'get') => {
      const operation = paths[path.replace(CUSTOMER_ID, '{id}')]![method]!;
      expect(operation['x-request-described'], path).toBeUndefined();
      const fields = (operation.parameters ?? []).filter((field) => field.in === 'query');
      expect(fields.every((field) => !field.required), path).toBe(true);
      return fields.map((field) => field.name).sort().join(' ');
    };
    expect(query(LEVELS)).toBe('low out page pageSize productId q warehouseId');
    expect(query(LEGACY)).toBe('limit productId');
    expect(query(WAITING)).toBe('page pageSize productId status');
    expect(query(WAREHOUSES)).toBe('activeOnly page pageSize withTotals');
    expect(query(CUSTOMERS)).toBe('customFieldFilters customerGroupId organizationId page pageSize q status');
    expect(query(CUSTOMER_ORDERS)).toBe('page pageSize');
    expect(query(MY_ORDERS)).toBe('page pageSize');
    expect(query(MY_ADDRESSES)).toBe('kind');
    expect(query(IMPORT, 'post')).toBe('dryRun fileName');
    expect(query(`${WAITING}/{id}`, 'patch')).toBe('');
    expect(paths[IMPORT]!['post']!.requestBody).toBeDefined();
    expect(paths[`${WAITING}/{id}`]!['patch']!.requestBody).toBeDefined();
  });

  it('cancels a request, whatever else the body holds, and nothing but cancels', async () => {
    const patch = (payload: object) =>
      h.app.inject({ method: 'PATCH', url: `${WAITING}/${randomUUID()}`, cookies: ADMIN, payload });
    expect((await patch({ status: 'cancelled', note: 1 })).statusCode).toBe(404);
    for (const payload of [{}, { status: 'queued' }, { status: ['cancelled'] }, []]) {
      const res = await patch(payload);
      expect(res.statusCode).toBe(400);
      expect(res.json()).toMatchObject({
        error: { code: 'VALIDATION_FAILED', message: 'Only `status: "cancelled"` is supported on this endpoint' },
      });
    }
  });

  it('takes a stock file as before, and refuses one that is no text', async () => {
    const file = { csv: 'sku,onHand\nNO-SUCH-SKU,1', warehouseId: WAREHOUSE };
    for (const payload of [file, { ...file, other: 1 }, { ...file, warehouseId: 5 }]) {
      for (const query of ['?dryRun=true', '?dryRun=1', '?fileName=', '?fileName=a&fileName=b&other=1']) {
        const res = await importCsv(query, payload);
        expect(res.statusCode, res.body).toBe(200);
        expect(res.json()).toMatchObject({ data: { rowsRead: 1, rowsApplied: 0 } });
      }
    }
    for (const payload of [{}, { ...file, csv: '' }, { ...file, warehouseId: '' }, { ...file, csv: 5 }, { ...file, csv: ['a'] }]) {
      const res = await importCsv('?dryRun=true', payload);
      expect(res.statusCode, res.body).toBe(400);
      expect(res.json()).toMatchObject({ error: { code: 'VALIDATION_FAILED', message: 'csv + warehouseId are required' } });
    }
  });
});
