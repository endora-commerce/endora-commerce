import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ERROR_CODES } from '@endora-commerce/contracts';
import { SalesChannel } from '@endora-commerce/platform/kernel';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { withModuleOff } from '../../helpers/off-state.js';
import { Product, ProductVariant } from '../../helpers/package-entities.js';
import { setupVisibilityLinesFixture, tier, type VisibilityLinesFixture } from '../../helpers/visibility-lines-fixture.js';
import { flagsOf, settleFlags } from '../../integration/product_visibility_rules/fixtures.js';

/**
 * Issue #1624 — the admin products list filters by category, sales channel and
 * stock state, and "select all matching" (`resolve-ids`) narrows by exactly the
 * same filters. Without the second half a bulk edit or delete started from a
 * filtered list would act on products outside the filter.
 *
 * - `categoryId` keeps the products in that category or any descendant;
 * - `salesChannelId` keeps the products bound to that channel (Principle XII —
 *   through the kernel's membership accessor, never a hand-written join);
 * - `stock=low|out` uses the Inventory list's definitions: out is a managed
 *   product whose cumulative on-hand is 0 or less, low is a managed product with
 *   a threshold whose on-hand is above 0 and at or below it;
 * - a malformed value answers `400 VALIDATION_FAILED` naming the field;
 * - with `inventory` off the list says the stock filter is unavailable, and a
 *   stock filter is refused (`503 MODULE_DISABLED`) rather than ignored — an
 *   ignored filter would hand select-all the whole catalogue.
 *
 * Every row asserted on is this file's own, found through a per-run SKU in `q`.
 */
describe('admin products list — category, channel and stock filters (issue #1624)', () => {
  let h: BackendServerHandle;
  const admin = { cookies: { b2b_session: 'stub-admin-session' } };
  const run = randomUUID().slice(0, 8);
  const prefix = `FILT-${run}`;
  const DEFAULT_WAREHOUSE_ID = '00000000-0000-4000-8000-00000000d017';

  interface ListBody {
    data: Array<{ id: string }>;
    pagination: { total: number };
    stockFilterAvailable: boolean;
  }

  let categoryId: string;
  let childCategoryId: string;
  let vipChannelId: string;
  /** In the child category, bound to the VIP channel too, out of stock. */
  let outInChild: string;
  /** In the root category, low on stock. */
  let lowInRoot: string;
  /** No category, plenty of stock. */
  let plenty: string;
  /** Unmanaged stock at zero: never "out". */
  let unmanaged: string;

  async function createCategory(slug: string, parentCategoryId?: string): Promise<string> {
    const res = await h.app.inject({
      method: 'POST',
      url: '/api/v1/admin/catalog/categories',
      ...admin,
      payload: { name: { en: slug }, slug, ...(parentCategoryId ? { parentCategoryId } : {}) },
    });
    expect(res.statusCode, res.body).toBe(201);
    return (res.json() as { data: { id: string } }).data.id;
  }

  async function createProduct(suffix: string, categoryIds: string[]): Promise<string> {
    const sku = `${prefix}-${suffix}`;
    const res = await h.app.inject({
      method: 'POST',
      url: '/api/v1/admin/catalog/products',
      ...admin,
      payload: {
        sku,
        type: 'simple',
        name: sku,
        description: 'desc',
        categoryIds,
        attributeValues: {},
        visibility: 'public',
        status: 'active',
      },
    });
    expect(res.statusCode, res.body).toBe(201);
    return (res.json() as { data: { id: string } }).data.id;
  }

  async function patchProduct(id: string, payload: Record<string, unknown>): Promise<void> {
    const res = await h.app.inject({ method: 'PATCH', url: `/api/v1/admin/catalog/products/${id}`, ...admin, payload });
    expect(res.statusCode, res.body).toBe(200);
  }

  async function setOnHand(productId: string, onHand: number): Promise<void> {
    const res = await h.app.inject({
      method: 'PUT',
      url: '/api/v1/admin/inventory/levels',
      ...admin,
      payload: { productId, warehouseId: DEFAULT_WAREHOUSE_ID, onHand },
    });
    expect(res.statusCode, res.body).toBe(200);
  }

  async function listRaw(query: string): Promise<{ statusCode: number; json: () => unknown }> {
    return h.app.inject({
      method: 'GET',
      url: `/api/v1/admin/catalog/products?pageSize=500&q=${prefix}${query ? `&${query}` : ''}`,
      ...admin,
    });
  }

  async function list(query: string): Promise<ListBody> {
    const res = await listRaw(query);
    expect(res.statusCode).toBe(200);
    return res.json() as ListBody;
  }

  async function resolveRaw(body: Record<string, unknown>): Promise<{ statusCode: number; json: () => unknown }> {
    return h.app.inject({
      method: 'POST',
      url: '/api/v1/admin/catalog/products/resolve-ids',
      ...admin,
      payload: { archived: 'exclude', q: prefix, ...body },
    });
  }

  async function resolve(body: Record<string, unknown>): Promise<string[]> {
    const res = await resolveRaw(body);
    expect(res.statusCode).toBe(200);
    return [...(res.json() as { data: { productIds: string[] } }).data.productIds].sort();
  }

  const ids = (body: ListBody): string[] => body.data.map((p) => p.id).sort();

  /** The list and the selection must agree, filter for filter. */
  async function expectBoth(
    query: string,
    body: Record<string, unknown>,
    expected: string[],
  ): Promise<void> {
    expect(ids(await list(query)), `list ?${query}`).toEqual([...expected].sort());
    expect(await resolve(body), `resolve-ids ${JSON.stringify(body)}`).toEqual([...expected].sort());
  }

  beforeAll(async () => {
    h = await setupBackendServer();

    categoryId = await createCategory(`filt-${run}`);
    childCategoryId = await createCategory(`filt-${run}-child`, categoryId);

    outInChild = await createProduct('OUT', [childCategoryId]);
    lowInRoot = await createProduct('LOW', [categoryId]);
    plenty = await createProduct('PLENTY', []);
    unmanaged = await createProduct('UNMANAGED', []);

    await patchProduct(lowInRoot, { lowStockThreshold: 5 });
    await patchProduct(plenty, { lowStockThreshold: 5 });
    await patchProduct(unmanaged, { manageStock: false });
    await setOnHand(outInChild, 0);
    await setOnHand(lowInRoot, 3);
    await setOnHand(plenty, 50);
    await setOnHand(unmanaged, 0);

    // Every admin-created product lands in the default channel; one of them is
    // bound to the VIP channel as well, so a channel filter has something to narrow.
    const em = h.em();
    const vip = await em.findOne(SalesChannel, { code: 'pl_b2b_vip' });
    expect(vip, 'the harness seeds pl_b2b_vip').not.toBeNull();
    vipChannelId = vip!.id;
    await em
      .getConnection()
      .execute(`insert into sales_channel_products (sales_channel_id, product_id) values (?, ?)`, [
        vipChannelId,
        outInChild,
      ]);
  }, 60_000);

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  it('lists every one of this file\'s products with no narrowing filter, and offers the stock filter', async () => {
    const body = await list('');
    expect(ids(body)).toEqual([outInChild, lowInRoot, plenty, unmanaged].sort());
    expect(body.stockFilterAvailable).toBe(true);
  });

  it('categoryId keeps the category and its descendants, in the list and in the selection', async () => {
    await expectBoth(`categoryId=${categoryId}`, { categoryId }, [outInChild, lowInRoot]);
    await expectBoth(`categoryId=${childCategoryId}`, { categoryId: childCategoryId }, [outInChild]);
  });

  it('an unknown category matches nothing rather than everything', async () => {
    const missing = randomUUID();
    await expectBoth(`categoryId=${missing}`, { categoryId: missing }, []);
  });

  it('salesChannelId keeps the products bound to that channel', async () => {
    await expectBoth(`salesChannelId=${vipChannelId}`, { salesChannelId: vipChannelId }, [outInChild]);
  });

  it('stock=out and stock=low follow the Inventory list\'s definitions', async () => {
    await expectBoth('stock=out', { stock: 'out' }, [outInChild]);
    await expectBoth('stock=low', { stock: 'low' }, [lowInRoot]);
  });

  it('the filters combine', async () => {
    await expectBoth(`categoryId=${categoryId}&stock=low`, { categoryId, stock: 'low' }, [lowInRoot]);
    await expectBoth(
      `categoryId=${categoryId}&salesChannelId=${vipChannelId}&stock=low`,
      { categoryId, salesChannelId: vipChannelId, stock: 'low' },
      [],
    );
  });

  it.each([
    ['categoryId', 'categoryId=not-a-uuid', { categoryId: 'not-a-uuid' }],
    ['salesChannelId', 'salesChannelId=not-a-uuid', { salesChannelId: 'not-a-uuid' }],
    ['stock', 'stock=high', { stock: 'high' }],
  ])('a malformed %s answers 400 VALIDATION_FAILED', async (field, query, body) => {
    const listRes = await listRaw(query);
    expect(listRes.statusCode).toBe(400);
    const listError = (listRes.json() as { error: { code: string; details?: { field?: string } } }).error;
    expect(listError.code).toBe(ERROR_CODES.VALIDATION_FAILED);
    expect(listError.details?.field).toBe(field);

    const resolveRes = await resolveRaw(body);
    expect(resolveRes.statusCode).toBe(400);
  });

  it('with inventory off the stock filter is unavailable and refused, never ignored', async () => {
    await withModuleOff('inventory', 'platform-unavailable', async () => {
      const body = await list('');
      expect(body.stockFilterAvailable).toBe(false);
      expect(ids(body)).toEqual([outInChild, lowInRoot, plenty, unmanaged].sort());

      const listRes = await listRaw('stock=out');
      expect(listRes.statusCode).toBe(503);
      expect((listRes.json() as { error: { code: string } }).error.code).toBe(ERROR_CODES.MODULE_DISABLED);

      const resolveRes = await resolveRaw({ stock: 'out' });
      expect(resolveRes.statusCode).toBe(503);
      expect((resolveRes.json() as { error: { code: string } }).error.code).toBe(ERROR_CODES.MODULE_DISABLED);
    });
  });

  // --- spec 208 T033 (R-8, Q-10, Q-12; FR-011, FR-015) — filter[attr.<key>] ------------------------

  describe('attribute filter (spec 208 T033)', () => {
    const k = `t033_${run.replace(/[^a-f0-9]/g, '')}`;
    const A = {
      brand: `${k}_brand`,
      finish: `${k}_finish`,
      watts: `${k}_watts`,
      dimmable: `${k}_dimmable`,
      size: `${k}_size`,
      colour: `${k}_colour`,
      secret: `${k}_secret`,
    };
    const ap = `ATTR-${run}`;
    const p: Record<string, string> = {};

    async function createAttribute(
      key: string,
      valueType: string,
      flags: { filterable: boolean; axis?: boolean },
      options: string[] = [],
    ): Promise<void> {
      const res = await h.app.inject({
        method: 'POST',
        url: '/api/v1/admin/catalog/attributes',
        ...admin,
        payload: {
          key,
          label: { 'en-US': `${key} label` },
          labelDefault: key,
          valueType,
          isSearchable: false,
          isFilterable: flags.filterable,
          isVariantAxis: flags.axis ?? false,
          ...(options.length > 0
            ? { options: options.map((value) => ({ value, labelDefault: value.toUpperCase(), label: {}, isDefault: false })) }
            : {}),
        },
      });
      expect(res.statusCode, res.body).toBe(201);
    }

    async function seedProduct(
      name: string,
      values: Record<string, unknown>,
      opts: { type?: string; status?: string; archived?: boolean } = {},
    ): Promise<string> {
      const em = h.em().fork();
      const sku = `${ap}-${name}`;
      const product = em.create(Product, {
        sku,
        slug: sku.toLowerCase(),
        type: (opts.type ?? 'simple') as 'simple',
        status: (opts.status ?? 'active') as 'active',
        name: sku,
        description: 'spec 208 T033',
        visibility: 'public',
        attributeValues: values,
        ...(opts.archived ? { archivedAt: new Date() } : {}),
      });
      await em.persist(product).flush();
      return product.id;
    }

    async function seedVariant(parent: string, sku: string, values: Record<string, unknown>, deleted = false): Promise<string> {
      const em = h.em().fork();
      const variant = em.create(ProductVariant, {
        parentProductId: parent,
        sku: `${ap}-${sku}`,
        variantAttributeValues: values,
        ...(deleted ? { deletedAt: new Date() } : {}),
      });
      await em.persist(variant).flush();
      return variant.id;
    }

    const attr = (key: string, ...values: string[]) => values.map((v) => `filter[attr.${encodeURIComponent(key)}]=${encodeURIComponent(v)}`).join('&');
    const listAttr = async (query: string, cookies: Record<string, string> = admin.cookies, withPrefix = true) => {
      const res = await h.app.inject({
        method: 'GET',
        url: `/api/v1/admin/catalog/products?pageSize=500${withPrefix ? `&q=${ap}` : ''}${query ? `&${query}` : ''}`,
        cookies,
      });
      return res;
    };
    const listOk = async (query: string, cookies: Record<string, string> = admin.cookies, withPrefix = true) => {
      const res = await listAttr(query, cookies, withPrefix);
      expect(res.statusCode, res.body).toBe(200);
      return res.json() as ListBody & { counts: Record<string, number> };
    };
    const resolveAttr = async (body: Record<string, unknown>, cookies: Record<string, string> = admin.cookies) => {
      const res = await h.app.inject({
        method: 'POST',
        url: '/api/v1/admin/catalog/products/resolve-ids',
        cookies,
        payload: { archived: 'exclude', q: ap, ...body },
      });
      return res;
    };
    type Filters = Array<{ key: string; values: string[] }>;
    /** The list (rows and total) and resolve-ids agree with `expected`. */
    async function expectAttr(query: string, filters: Filters, expected: string[], extraBody: Record<string, unknown> = {}): Promise<void> {
      const body = await listOk(query);
      const want = expected.map((n) => p[n]!).sort();
      expect(ids(body), `list ?${query}`).toEqual(want);
      expect(body.pagination.total, `total ?${query}`).toBe(want.length);
      const res = await resolveAttr({ attributeFilters: filters, ...extraBody });
      expect(res.statusCode, res.body).toBe(200);
      expect([...(res.json() as { data: { productIds: string[] } }).data.productIds].sort(), `resolve-ids ${query}`).toEqual(want);
    }

    beforeAll(async () => {
      await createAttribute(A.brand, 'string', { filterable: true });
      await createAttribute(A.finish, 'multiselect', { filterable: true }, ['oak', 'walnut', 'ash']);
      await createAttribute(A.watts, 'number', { filterable: true });
      await createAttribute(A.dimmable, 'boolean', { filterable: true });
      await createAttribute(A.size, 'select', { filterable: true, axis: true }, ['l', 'm', 's']);
      await createAttribute(A.colour, 'select', { filterable: true, axis: true }, ['red', 'blue', 'green']);
      await createAttribute(A.secret, 'string', { filterable: false });

      // Product-level: the stored spellings differ on purpose (number/boolean as JSON and as string,
      // a multiselect as an array and as a scalar).
      p['A'] = await seedProduct('A', { [A.brand]: 'acme', [A.finish]: ['oak', 'walnut'], [A.watts]: 60, [A.dimmable]: true });
      p['B'] = await seedProduct('B', { [A.brand]: 'acme', [A.finish]: ['ash'], [A.watts]: '60', [A.dimmable]: 'true' });
      p['C'] = await seedProduct('C', { [A.brand]: 'zeta', [A.finish]: 'oak', [A.watts]: 40, [A.dimmable]: false });

      // Variant-level: P1 (L-blue, M-red), P2 (L-red, inactive), P3 (no variants), P5 (only a
      // soft-deleted L-red), P6 (L-red, archived).
      p['P1'] = await seedProduct('P1', { [A.brand]: 'acme' }, { type: 'configurable' });
      await seedVariant(p['P1'], 'P1-LB', { [A.size]: 'l', [A.colour]: 'blue' });
      await seedVariant(p['P1'], 'P1-MR', { [A.size]: 'm', [A.colour]: 'red' });
      p['P2'] = await seedProduct('P2', { [A.brand]: 'zeta' }, { type: 'configurable', status: 'inactive' });
      await seedVariant(p['P2'], 'P2-LR', { [A.size]: 'l', [A.colour]: 'red' });
      p['P3'] = await seedProduct('P3', { [A.size]: 'l', [A.colour]: 'red' }, { type: 'configurable' });
      p['P5'] = await seedProduct('P5', {}, { type: 'configurable' });
      await seedVariant(p['P5'], 'P5-LR', { [A.size]: 'l', [A.colour]: 'red' }, true);
      p['P6'] = await seedProduct('P6', {}, { type: 'configurable', archived: true });
      await seedVariant(p['P6'], 'P6-LR', { [A.size]: 'l', [A.colour]: 'red' });
    });

    describe('product-level', () => {
      it('one key with one value', async () => {
        await expectAttr(attr(A.brand, 'acme'), [{ key: A.brand, values: ['acme'] }], ['A', 'B', 'P1']);
      });
      it('one key with two values is an OR', async () => {
        await expectAttr(attr(A.brand, 'acme', 'zeta'), [{ key: A.brand, values: ['acme', 'zeta'] }], ['A', 'B', 'C', 'P1', 'P2']);
      });
      it('two keys are an AND', async () => {
        await expectAttr(
          `${attr(A.brand, 'acme')}&${attr(A.finish, 'oak')}`,
          [
            { key: A.brand, values: ['acme'] },
            { key: A.finish, values: ['oak'] },
          ],
          ['A'],
        );
      });
      it('a multiselect matches a value in its array, and a scalar spelling', async () => {
        await expectAttr(attr(A.finish, 'oak'), [{ key: A.finish, values: ['oak'] }], ['A', 'C']);
        await expectAttr(attr(A.finish, 'ash'), [{ key: A.finish, values: ['ash'] }], ['B']);
      });
      it('a number matches whether stored as a JSON number or a string', async () => {
        await expectAttr(attr(A.watts, '60'), [{ key: A.watts, values: ['60'] }], ['A', 'B']);
        await expectAttr(attr(A.watts, '60.0'), [{ key: A.watts, values: ['60.0'] }], ['A', 'B']);
        await expectAttr(attr(A.watts, '40'), [{ key: A.watts, values: ['40'] }], ['C']);
      });
      it('a boolean matches whether stored as a JSON boolean or a string', async () => {
        await expectAttr(attr(A.dimmable, 'true'), [{ key: A.dimmable, values: ['true'] }], ['A', 'B']);
        await expectAttr(attr(A.dimmable, 'false'), [{ key: A.dimmable, values: ['false'] }], ['C']);
      });
    });

    describe('variant-level (Q-12: every variant key on one and the same live variant)', () => {
      it('size=L → P1, P2 (P3 has no variants, P5 only a deleted one, P6 is archived)', async () => {
        await expectAttr(attr(A.size, 'l'), [{ key: A.size, values: ['l'] }], ['P1', 'P2']);
      });
      it('size=L&colour=red → P2 only', async () => {
        await expectAttr(
          `${attr(A.size, 'l')}&${attr(A.colour, 'red')}`,
          [
            { key: A.size, values: ['l'] },
            { key: A.colour, values: ['red'] },
          ],
          ['P2'],
        );
      });
      it('size=L&size=M&colour=red → P1, P2', async () => {
        await expectAttr(
          `${attr(A.size, 'l', 'm')}&${attr(A.colour, 'red')}`,
          [
            { key: A.size, values: ['l', 'm'] },
            { key: A.colour, values: ['red'] },
          ],
          ['P1', 'P2'],
        );
      });
      it('P1 is listed once when both its variants match', async () => {
        const body = await listOk(attr(A.size, 'l', 'm'));
        expect(body.data.filter((r) => r.id === p['P1']).length).toBe(1);
        expect(body.pagination.total).toBe(body.data.length);
        expect(ids(body)).toEqual([p['P1']!, p['P2']!].sort());
      });
    });

    describe('mixed and combined', () => {
      it('a product-level key and two variant-level keys AND together', async () => {
        const f = (brand: string) => [
          { key: A.brand, values: [brand] },
          { key: A.size, values: ['l'] },
          { key: A.colour, values: ['blue'] },
        ];
        await expectAttr(`${attr(A.brand, 'acme')}&${attr(A.size, 'l')}&${attr(A.colour, 'blue')}`, f('acme'), ['P1']);
        await expectAttr(`${attr(A.brand, 'zeta')}&${attr(A.size, 'l')}&${attr(A.colour, 'blue')}`, f('zeta'), []);
      });
      it('combines with status, type, q and archived', async () => {
        const L = [{ key: A.size, values: ['l'] }];
        await expectAttr(`${attr(A.size, 'l')}&status=active`, L, ['P1'], { status: 'active' });
        await expectAttr(`${attr(A.size, 'l')}&status=inactive`, L, ['P2'], { status: 'inactive' });
        await expectAttr(`${attr(A.size, 'l')}&type=configurable`, L, ['P1', 'P2'], { type: 'configurable' });
        await expectAttr(`${attr(A.size, 'l')}&type=simple`, L, [], { type: 'simple' });
        await expectAttr(`${attr(A.size, 'l')}&archived=only`, L, ['P6'], { archived: 'only' });
        await expectAttr(`${attr(A.size, 'l')}&archived=include`, L, ['P1', 'P2', 'P6'], { archived: 'include' });
        const narrowQ = await listOk(`${attr(A.size, 'l')}&q=${ap}-P1`, admin.cookies, false);
        expect(ids(narrowQ)).toEqual([p['P1']]);
      });
      it('pagination.total equals the rows; counts ignore the attribute filter, as every other filter', async () => {
        const unfiltered = await listOk('');
        const filtered = await listOk(attr(A.size, 'l'));
        expect(filtered.pagination.total).toBe(filtered.data.length);
        expect(filtered.counts).toEqual(unfiltered.counts);
      });
      it('pages through the filtered rows', async () => {
        const res = await h.app.inject({
          method: 'GET',
          url: `/api/v1/admin/catalog/products?pageSize=1&page=1&q=${ap}&${attr(A.brand, 'acme')}`,
          ...admin,
        });
        expect(res.statusCode, res.body).toBe(200);
        const body = res.json() as ListBody;
        expect(body.data).toHaveLength(1);
        expect(body.pagination.total).toBe(3);
      });
    });

    describe('refusals', () => {
      const errorOf = (res: { json: () => unknown }) =>
        (res.json() as { error: { code: string; details?: unknown } }).error;

      it.each([
        ['a non-filterable key', () => A.secret],
        ['an unknown key', () => `${k}_nope`],
        ['a dotted key', () => `${k}.brand`],
        ['the key __proto__', () => '__proto__'],
        ['the key constructor', () => 'constructor'],
      ])('%s → 400 FILTER_NOT_ALLOWED with its path, from the list and from resolve-ids', async (_label, keyOf) => {
        const key = keyOf();
        const res = await listAttr(attr(key, 'x'));
        expect(res.statusCode).toBe(400);
        const error = errorOf(res);
        expect(error.code).toBe(ERROR_CODES.FILTER_NOT_ALLOWED);
        expect(JSON.stringify(error.details)).toContain(`filter[attr.${key}]`);

        const resolved = await resolveAttr({ attributeFilters: [{ key, values: ['x'] }] });
        expect(resolved.statusCode).toBe(400);
        expect(errorOf(resolved).code).toBe(ERROR_CODES.FILTER_NOT_ALLOWED);
      });

      it('more than 10 keys, more than 20 values for a key, or more than 50 terms in total → 400', async () => {
        const keys = Array.from({ length: 11 }, (_, i) => `${k}_k${i}`);
        const tooManyKeys = await listAttr(keys.map((key) => attr(key, 'x')).join('&'));
        expect(tooManyKeys.statusCode).toBe(400);
        expect(errorOf(tooManyKeys).code).toBe(ERROR_CODES.VALIDATION_FAILED);
        const values21 = Array.from({ length: 21 }, (_, i) => `v${i}`);
        const tooManyValues = await listAttr(attr(A.brand, ...values21));
        expect(tooManyValues.statusCode).toBe(400);
        expect(errorOf(tooManyValues).code).toBe(ERROR_CODES.VALIDATION_FAILED);
        const values17 = Array.from({ length: 17 }, (_, i) => `v${i}`);
        const tooManyTerms = await listAttr([A.brand, A.watts, A.finish].map((key) => attr(key, ...values17)).join('&'));
        expect(tooManyTerms.statusCode).toBe(400);
        expect(errorOf(tooManyTerms).code).toBe(ERROR_CODES.VALIDATION_FAILED);

        expect((await resolveAttr({ attributeFilters: keys.map((key) => ({ key, values: ['x'] })) })).statusCode).toBe(400);
        expect((await resolveAttr({ attributeFilters: [{ key: A.brand, values: values21 }] })).statusCode).toBe(400);
        expect(
          (await resolveAttr({ attributeFilters: [A.brand, A.watts, A.finish].map((key) => ({ key, values: values17 })) })).statusCode,
        ).toBe(400);
      });

      it.each([
        ['a bad number', () => A.watts, 'sixty'],
        ['a bad boolean', () => A.dimmable, 'yes'],
        ['a select value that is no option', () => A.size, 'xl'],
        ['a multiselect value that is no option', () => A.finish, 'pine'],
      ])('%s → 400 VALIDATION_FAILED', async (_label, keyOf, value) => {
        const res = await listAttr(attr(keyOf(), value));
        expect(res.statusCode, res.body).toBe(400);
        expect(errorOf(res).code).toBe(ERROR_CODES.VALIDATION_FAILED);
        const resolved = await resolveAttr({ attributeFilters: [{ key: keyOf(), values: [value] }] });
        expect(resolved.statusCode).toBe(400);
      });

      it('a key named twice in resolve-ids → 400', async () => {
        const res = await resolveAttr({
          attributeFilters: [
            { key: A.brand, values: ['acme'] },
            { key: A.brand, values: ['zeta'] },
          ],
        });
        expect(res.statusCode).toBe(400);
      });
    });

    /**
     * FR-015, A-10; S1 (202 FR-040). The restricted administrator of `visibility-lines-fixture.ts`
     * sees what has a EUR price above zero. P1's two variants are priced, P2's only variant is not
     * (P2 hidden), and P4 is visible through its M variant while its only L variant is hidden.
     */
    describe('restricted administrator', () => {
      let fx: VisibilityLinesFixture;
      const priced = { type: 'fixed' as const, tiers: tier('5') };

      beforeAll(async () => {
        fx = await setupVisibilityLinesFixture(h);
        const em = h.em().fork();
        const variants = await em.find(ProductVariant, { parentProductId: { $in: [p['P1']!, p['P2']!] } });
        const of = (parent: string) => variants.filter((v) => v.parentProductId === parent).map((v) => v.id);
        await fx.setBase(p['P1']!, 'EUR', { product: [], variants: Object.fromEntries(of(p['P1']!).map((id) => [id, priced])) });
        await fx.setBase(p['P2']!, 'EUR', { product: [], variants: Object.fromEntries(of(p['P2']!).map((id) => [id, null])) });
        p['P4'] = await seedProduct('P4', {}, { type: 'configurable' });
        const lGreen = await seedVariant(p['P4'], 'P4-LG', { [A.size]: 'l', [A.colour]: 'green' });
        const mGreen = await seedVariant(p['P4'], 'P4-MG', { [A.size]: 'm', [A.colour]: 'green' });
        await fx.setBase(p['P4'], 'EUR', { product: [], variants: { [lGreen]: null, [mGreen]: priced } });
        await flagsOf(h).requestRebuild(['EUR']);
        await settleFlags(h);
      }, 120_000);

      afterAll(async () => {
        await fx.teardown();
      });

      const sizeL = [{ key: A.size, values: ['l'] }];

      it('the platform administrator sees P1, P2 and P4 for size=L', async () => {
        expect(ids(await listOk(attr(A.size, 'l')))).toEqual([p['P1']!, p['P2']!, p['P4']!].sort());
      });

      it('the restricted administrator gets P1 only for size=L, in the list, its total and resolve-ids', async () => {
        const body = await listOk(attr(A.size, 'l'), fx.restricted.cookies);
        expect(ids(body)).toEqual([p['P1']]);
        expect(body.pagination.total).toBe(1);
        const res = await resolveAttr({ attributeFilters: sizeL }, fx.restricted.cookies);
        expect(res.statusCode, res.body).toBe(200);
        expect((res.json() as { data: { productIds: string[]; total: number } }).data).toEqual({ productIds: [p['P1']], total: 1 });
      });

      it('P4 is visible, but its hidden L variant does not make it match (S1)', async () => {
        expect(ids(await listOk(attr(A.size, 'm'), fx.restricted.cookies))).toEqual([p['P1']!, p['P4']!].sort());
        expect(ids(await listOk(`${attr(A.size, 'l')}&${attr(A.colour, 'green')}`, fx.restricted.cookies))).toEqual([]);
      });

      it('an attribute filter alone counts as narrowed: the total is the filtered rows, not the visible badges', async () => {
        // No `q`: the attribute filter is the request's only filter besides visibility.
        const body = await listOk(attr(A.size, 'l'), fx.restricted.cookies, false);
        expect(ids(body)).toEqual([p['P1']]);
        expect(body.pagination.total).toBe(1);
        const unfiltered = await listOk('', fx.restricted.cookies, false);
        expect(unfiltered.pagination.total).toBeGreaterThan(1);
        // The badges are narrowed by visibility only, whatever the attribute filter.
        expect(body.counts).toEqual(unfiltered.counts);
      });
    });

    /**
     * Review fix round 1 (finding 7) — the exact string the picker builds
     * (`packages/admin-kit/src/components/product-browser/product-browser-api.ts`), pinned literally here
     * and in `admin/test/kit/kit-product-browser-api.test.ts`: the backend suite cannot import admin-kit.
     * The list must parse it to the same filters the structured `resolve-ids` body names.
     */
    describe('the query string the picker builds', () => {
      const PICKER_QUERY =
        'page=0&pageSize=25' +
        '&filter%5Battr.t208qs_brand%5D=Acme+%26+Co&filter%5Battr.t208qs_brand%5D=Za%C5%BC%C3%B3%C5%82%C4%87+50%25' +
        '&filter%5Battr.t208qs_size%5D=L&filter%5Battr.t208qs_size%5D=x%2By%3Dz%2F%3F%23';
      const PICKER_FILTERS: Filters = [
        { key: 't208qs_brand', values: ['Acme & Co', 'Zażółć 50%'] },
        { key: 't208qs_size', values: ['L', 'x+y=z/?#'] },
      ];
      const PICKER_ODD_KEY_QUERY = 'page=0&pageSize=25&filter%5Battr.gr%C3%B6%C3%9Fe+x%5D=a+b';

      beforeAll(async () => {
        // Fixed keys, because the string is a literal: created once per database, then reused.
        for (const key of ['t208qs_brand', 't208qs_size']) {
          const res = await h.app.inject({
            method: 'POST',
            url: '/api/v1/admin/catalog/attributes',
            ...admin,
            payload: { key, label: { 'en-US': key }, labelDefault: key, valueType: 'string', isSearchable: false, isFilterable: true, isVariantAxis: false },
          });
          expect([201, 409], res.body).toContain(res.statusCode);
        }
        p['Q1'] = await seedProduct('Q1', { t208qs_brand: 'Acme & Co', t208qs_size: 'L' });
        p['Q2'] = await seedProduct('Q2', { t208qs_brand: 'Zażółć 50%', t208qs_size: 'x+y=z/?#' });
        p['Q3'] = await seedProduct('Q3', { t208qs_brand: 'Acme & Co', t208qs_size: 'M' });
        p['Q4'] = await seedProduct('Q4', { t208qs_brand: 'Acme + Co', t208qs_size: 'L' });
        p['Q5'] = await seedProduct('Q5', { t208qs_brand: 'Zażółć 50', t208qs_size: 'x y=z/?#' });
      });

      it('several keys, several values, and values that need encoding parse to the same filters', async () => {
        const res = await h.app.inject({ method: 'GET', url: `/api/v1/admin/catalog/products?${PICKER_QUERY}&q=${ap}-Q`, ...admin });
        expect(res.statusCode, res.body).toBe(200);
        const body = res.json() as ListBody;
        const want = [p['Q1']!, p['Q2']!].sort();
        expect(ids(body)).toEqual(want);
        expect(body.pagination.total).toBe(2);
        const resolved = await resolveAttr({ attributeFilters: PICKER_FILTERS, q: `${ap}-Q` });
        expect(resolved.statusCode, resolved.body).toBe(200);
        expect([...(resolved.json() as { data: { productIds: string[] } }).data.productIds].sort()).toEqual(want);
      });

      it('a key that needs encoding is decoded: the refusal names it as typed', async () => {
        const res = await h.app.inject({ method: 'GET', url: `/api/v1/admin/catalog/products?${PICKER_ODD_KEY_QUERY}`, ...admin });
        expect(res.statusCode, res.body).toBe(400);
        const error = (res.json() as { error: { code: string; details: Array<{ path: string }> } }).error;
        expect(error.code).toBe(ERROR_CODES.FILTER_NOT_ALLOWED);
        expect(error.details[0]!.path).toBe('filter[attr.größe x]');
      });
    });
  });
});
