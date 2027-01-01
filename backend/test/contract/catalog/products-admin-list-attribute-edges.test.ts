import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ERROR_CODES } from '@endora-commerce/contracts';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { Product, ProductVariant } from '../../helpers/package-entities.js';
import { roleWith, type TestRole } from '../../integration/product_visibility_rules/fixtures.js';

/**
 * `specs/208-quote-line-editing/` T033 (R-8; FR-011, FR-015; Q-10, Q-12) — edge cases of the admin
 * product list's `filter[attr.<key>]`, beyond the main matrix in `products-admin-list-filters.test.ts`:
 * hostile string values, number and boolean spellings, the exact request limits, a filter combined with
 * search / category / type / status / archived, page two, and an administrator who sees no product.
 *
 * Every assertion compares the list's rows, its `pagination.total` and `resolve-ids` with one expected set.
 */
describe('admin products list — attribute filter edge cases (spec 208 T033)', () => {
  let h: BackendServerHandle;
  const admin = { cookies: { b2b_session: 'stub-admin-session' } };
  const run = randomUUID().slice(0, 8);
  const k = `t033e_${run.replace(/[^a-f0-9]/g, '')}`;
  const ap = `EDGE-${run}`;
  const A = {
    str: `${k}_str`,
    num: `${k}_num`,
    flag: `${k}_flag`,
    multi: `${k}_multi`,
    size: `${k}_size`,
    colour: `${k}_colour`,
  };
  const limitKeys = Array.from({ length: 10 }, (_, i) => `${k}_lim${i}`);
  const p: Record<string, string> = {};
  let unmapped: TestRole;

  interface ListBody {
    data: Array<{ id: string }>;
    pagination: { total: number };
    counts: Record<string, number>;
  }
  type Filters = Array<{ key: string; values: string[] }>;
  const ids = (body: { data: Array<{ id: string }> }): string[] => body.data.map((r) => r.id).sort();
  const q = (key: string, ...values: string[]) => values.map((v) => `filter[attr.${encodeURIComponent(key)}]=${encodeURIComponent(v)}`).join('&');

  async function createAttribute(key: string, valueType: string, axis = false, options: string[] = []): Promise<void> {
    const res = await h.app.inject({
      method: 'POST',
      url: '/api/v1/admin/catalog/attributes',
      ...admin,
      payload: {
        key,
        label: { 'en-US': key },
        labelDefault: key,
        valueType,
        isSearchable: false,
        isFilterable: true,
        isVariantAxis: axis,
        ...(options.length > 0 ? { options: options.map((value) => ({ value, labelDefault: value, label: {}, isDefault: false })) } : {}),
      },
    });
    expect(res.statusCode, res.body).toBe(201);
  }

  async function seed(name: string, values: Record<string, unknown>, opts: { type?: string; status?: string; archived?: boolean } = {}): Promise<string> {
    const em = h.em().fork();
    const sku = `${ap}-${name}`;
    const product = em.create(Product, {
      sku,
      slug: sku.toLowerCase(),
      type: (opts.type ?? 'simple') as 'simple',
      status: (opts.status ?? 'active') as 'active',
      name: sku,
      description: 'spec 208 T033 edges',
      visibility: 'public',
      attributeValues: values,
      ...(opts.archived ? { archivedAt: new Date() } : {}),
    });
    await em.persist(product).flush();
    p[name] = product.id;
    return product.id;
  }

  async function seedVariant(parent: string, sku: string, values: Record<string, unknown>, deleted = false): Promise<void> {
    const em = h.em().fork();
    await em.persist(em.create(ProductVariant, { parentProductId: parent, sku: `${ap}-${sku}`, variantAttributeValues: values, ...(deleted ? { deletedAt: new Date() } : {}) })).flush();
  }

  const list = (query: string, cookies: Record<string, string> = admin.cookies, prefix = true) =>
    h.app.inject({ method: 'GET', url: `/api/v1/admin/catalog/products?pageSize=500${prefix ? `&q=${ap}` : ''}${query ? `&${query}` : ''}`, cookies });
  const resolve = (body: Record<string, unknown>, cookies: Record<string, string> = admin.cookies) =>
    h.app.inject({ method: 'POST', url: '/api/v1/admin/catalog/products/resolve-ids', cookies, payload: { archived: 'exclude', q: ap, ...body } });

  /** The list, its total and resolve-ids agree with `expected`. */
  async function expectSet(query: string, filters: Filters, expected: string[], extra: Record<string, unknown> = {}, cookies = admin.cookies): Promise<void> {
    const res = await list(query, cookies);
    expect(res.statusCode, `${query}: ${res.body}`).toBe(200);
    const body = res.json() as ListBody;
    const want = expected.map((n) => p[n]!).sort();
    expect(ids(body), `list ?${query}`).toEqual(want);
    expect(body.pagination.total, `total ?${query}`).toBe(want.length);
    const r = await resolve({ attributeFilters: filters, ...extra }, cookies);
    expect(r.statusCode, r.body).toBe(200);
    const data = (r.json() as { data: { productIds: string[]; total: number } }).data;
    expect([...data.productIds].sort(), `resolve-ids ?${query}`).toEqual(want);
    expect(data.total).toBe(want.length);
  }

  beforeAll(async () => {
    h = await setupBackendServer();
    await createAttribute(A.str, 'string');
    await createAttribute(A.num, 'number');
    await createAttribute(A.flag, 'boolean');
    await createAttribute(A.multi, 'multiselect', false, ['a', 'b', 'c']);
    await createAttribute(A.size, 'select', true, ['l', 'm']);
    await createAttribute(A.colour, 'select', true, ['red', 'blue']);
    for (const key of limitKeys) await createAttribute(key, 'string');

    // Hostile strings: each product holds exactly one, and a filter must find exactly that one.
    await seed('Squote', { [A.str]: "it's" });
    await seed('Dquote', { [A.str]: 'say "hi"' });
    await seed('Percent', { [A.str]: '50%' });
    await seed('Fifty', { [A.str]: '50' });
    await seed('Backslash', { [A.str]: 'a\\b' });
    await seed('Unicode', { [A.str]: 'zażółć 🙂' });
    await seed('Underscore', { [A.str]: 'a_b' });
    await seed('Plain', { [A.str]: 'aXb' });
    await seed('Json', { [A.str]: '{"x":1}' });
    await seed('Absent', {});

    // Numbers: JSON 1, string "1", JSON 1.0 (raw), string "1.0", 10, 1.5.
    await seed('N1', { [A.num]: 1 });
    await seed('NS1', { [A.num]: '1' });
    await seed('N10', { [A.num]: 10 });
    await seed('N15', { [A.num]: 1.5 });
    await seed('NS10dot', { [A.num]: '1.0' });
    await seed('N1dot0', { [A.num]: 0 });
    await h.em().fork().getConnection().execute(`update "products" set "attribute_values" = ?::jsonb where "id" = ?`, [`{"${A.num}": 1.0}`, p['N1dot0']]);

    // Booleans: JSON and string spellings of both, and one without the attribute.
    await seed('Ft', { [A.flag]: true });
    await seed('Fts', { [A.flag]: 'true' });
    await seed('Ff', { [A.flag]: false });
    await seed('Ffs', { [A.flag]: 'false' });

    // Multiselect: array, array with several, scalar.
    await seed('Mab', { [A.multi]: ['a', 'b'] });
    await seed('Mc', { [A.multi]: ['c'] });
    await seed('Ma', { [A.multi]: 'a' });

    // Variants: V1 (live L-red), V2 (deleted L-red + live M-red), V3 (live L-blue + live M-red).
    await seed('V1', {}, { type: 'configurable' });
    await seedVariant(p['V1']!, 'V1-LR', { [A.size]: 'l', [A.colour]: 'red' });
    await seed('V2', {}, { type: 'configurable' });
    await seedVariant(p['V2']!, 'V2-LR', { [A.size]: 'l', [A.colour]: 'red' }, true);
    await seedVariant(p['V2']!, 'V2-MR', { [A.size]: 'm', [A.colour]: 'red' });
    await seed('V3', {}, { type: 'configurable' });
    await seedVariant(p['V3']!, 'V3-LB', { [A.size]: 'l', [A.colour]: 'blue' });
    await seedVariant(p['V3']!, 'V3-MR', { [A.size]: 'm', [A.colour]: 'red' });

    unmapped = await roleWith(h, ['rfqs:handle', 'catalog:read'], 'edge');
  }, 5 * 60_000);

  afterAll(async () => {
    if (h) await teardownBackendServer(h);
  });

  describe('string values are matched literally', () => {
    it.each([
      ['a single quote', "it's", 'Squote'],
      ['double quotes', 'say "hi"', 'Dquote'],
      ['a percent sign (no LIKE wildcard)', '50%', 'Percent'],
      ['a backslash', 'a\\b', 'Backslash'],
      ['non-ASCII text and an emoji', 'zażółć 🙂', 'Unicode'],
      ['an underscore (no LIKE wildcard)', 'a_b', 'Underscore'],
      ['a JSON-looking string', '{"x":1}', 'Json'],
    ])('%s', async (_label, value, product) => {
      await expectSet(q(A.str, value), [{ key: A.str, values: [value] }], [product]);
    });

    it('wildcards and injection-looking values match nothing and never fail', async () => {
      for (const value of ['%', '_', 'a%', "'; drop table products; --", '"] or 1=1 --', '\\']) {
        await expectSet(q(A.str, value), [{ key: A.str, values: [value] }], []);
      }
    });

    it('an empty value → 400 VALIDATION_FAILED, from the list and from resolve-ids', async () => {
      const res = await list(`filter[attr.${A.str}]=`);
      expect(res.statusCode).toBe(400);
      expect((res.json() as { error: { code: string } }).error.code).toBe(ERROR_CODES.VALIDATION_FAILED);
      expect((await resolve({ attributeFilters: [{ key: A.str, values: [''] }] })).statusCode).toBe(400);
    });

    it('a value of 201 characters → 400; of 200 → 200', async () => {
      expect((await list(q(A.str, 'x'.repeat(201)))).statusCode).toBe(400);
      expect((await list(q(A.str, 'x'.repeat(200)))).statusCode).toBe(200);
    });
  });

  describe('number and boolean spellings', () => {
    it('number 1 matches JSON 1, "1" and 1.0, and not 10 or 1.5', async () => {
      await expectSet(q(A.num, '1'), [{ key: A.num, values: ['1'] }], ['N1', 'NS1', 'N1dot0']);
    });
    it('number "1.0" matches the same, and the string "1.0" as well', async () => {
      await expectSet(q(A.num, '1.0'), [{ key: A.num, values: ['1.0'] }], ['N1', 'NS1', 'N1dot0', 'NS10dot']);
    });
    it('number 10 and 1.5 are distinct from 1', async () => {
      await expectSet(q(A.num, '10'), [{ key: A.num, values: ['10'] }], ['N10']);
      await expectSet(q(A.num, '1.5'), [{ key: A.num, values: ['1.5'] }], ['N15']);
    });
    it('a number with surrounding spaces is read as the number', async () => {
      await expectSet(q(A.num, ' 10 '), [{ key: A.num, values: [' 10 '] }], ['N10']);
    });
    it.each(['', ' ', 'NaN', 'Infinity', '1e999', '1,5', 'one', '0x10', '0b1', '0o7'])('a bad number %j → 400', async (value) => {
      const res = await list(`filter[attr.${A.num}]=${encodeURIComponent(value)}`);
      expect(res.statusCode, res.body).toBe(400);
    });
    it('boolean true and false each match both spellings, and a product without the value matches neither', async () => {
      await expectSet(q(A.flag, 'true'), [{ key: A.flag, values: ['true'] }], ['Ft', 'Fts']);
      await expectSet(q(A.flag, 'false'), [{ key: A.flag, values: ['false'] }], ['Ff', 'Ffs']);
      await expectSet(q(A.flag, 'true', 'false'), [{ key: A.flag, values: ['true', 'false'] }], ['Ft', 'Fts', 'Ff', 'Ffs']);
    });
    it.each(['TRUE', '1', 'yes', 'True'])('a bad boolean %j → 400', async (value) => {
      expect((await list(q(A.flag, value))).statusCode).toBe(400);
    });
    it('multiselect: a value matches an array member and the scalar, several values are an OR', async () => {
      await expectSet(q(A.multi, 'a'), [{ key: A.multi, values: ['a'] }], ['Mab', 'Ma']);
      await expectSet(q(A.multi, 'b'), [{ key: A.multi, values: ['b'] }], ['Mab']);
      await expectSet(q(A.multi, 'b', 'c'), [{ key: A.multi, values: ['b', 'c'] }], ['Mab', 'Mc']);
    });
  });

  describe('variant-level', () => {
    it('a soft-deleted variant never satisfies the shared-variant rule', async () => {
      // V2 has a deleted L-red and a live M-red: L + red must not match, M + red must.
      const lr = [{ key: A.size, values: ['l'] }, { key: A.colour, values: ['red'] }];
      await expectSet(`${q(A.size, 'l')}&${q(A.colour, 'red')}`, lr, ['V1']);
      const mr = [{ key: A.size, values: ['m'] }, { key: A.colour, values: ['red'] }];
      await expectSet(`${q(A.size, 'm')}&${q(A.colour, 'red')}`, mr, ['V2', 'V3']);
      await expectSet(q(A.size, 'l'), [{ key: A.size, values: ['l'] }], ['V1', 'V3']);
    });
    it('one variant must hold every key: V3 (L-blue, M-red) does not match L + red', async () => {
      const res = await list(`${q(A.size, 'l')}&${q(A.colour, 'red')}`);
      expect(ids(res.json() as ListBody)).not.toContain(p['V3']);
    });
  });

  describe('limits: exactly at, and one over', () => {
    it('10 keys is accepted, 11 is refused', async () => {
      const ten = limitKeys.map((key) => ({ key, values: ['x'] }));
      await expectSet(ten.map((f) => q(f.key, ...f.values)).join('&'), ten, []);
      const eleven = [...ten, { key: A.str, values: ['x'] }];
      expect((await list(eleven.map((f) => q(f.key, ...f.values)).join('&'))).statusCode).toBe(400);
      expect((await resolve({ attributeFilters: eleven })).statusCode).toBe(400);
    });
    it('20 values for one key is accepted, 21 is refused', async () => {
      const v = (n: number) => Array.from({ length: n }, (_, i) => `v${i}`);
      await expectSet(q(A.str, ...v(20)), [{ key: A.str, values: v(20) }], []);
      expect((await list(q(A.str, ...v(21)))).statusCode).toBe(400);
      expect((await resolve({ attributeFilters: [{ key: A.str, values: v(21) }] })).statusCode).toBe(400);
    });
    it('50 terms in total is accepted, 51 is refused', async () => {
      const v = (n: number, tag: string) => Array.from({ length: n }, (_, i) => `${tag}${i}`);
      const fifty = [
        { key: limitKeys[0]!, values: v(20, 'a') },
        { key: limitKeys[1]!, values: v(20, 'b') },
        { key: limitKeys[2]!, values: v(10, 'c') },
      ];
      await expectSet(fifty.map((f) => q(f.key, ...f.values)).join('&'), fifty, []);
      const fiftyOne = [...fifty.slice(0, 2), { key: limitKeys[2]!, values: v(11, 'c') }];
      expect((await list(fiftyOne.map((f) => q(f.key, ...f.values)).join('&'))).statusCode).toBe(400);
      expect((await resolve({ attributeFilters: fiftyOne })).statusCode).toBe(400);
    });
  });

  describe('combined with search, category, type, status, archived and paging', () => {
    let categoryId: string;
    beforeAll(async () => {
      const cat = await h.app.inject({
        method: 'POST',
        url: '/api/v1/admin/catalog/categories',
        ...admin,
        payload: { name: { en: `edge-${run}` }, slug: `edge-${run}` },
      });
      expect(cat.statusCode, cat.body).toBe(201);
      categoryId = (cat.json() as { data: { id: string } }).data.id;
      await seed('CatA', { [A.str]: 'combo' });
      await seed('CatB', { [A.str]: 'combo' }, { status: 'inactive' });
      await seed('CatC', { [A.str]: 'combo' }, { archived: true });
      await seed('CatD', { [A.str]: 'combo' }, { type: 'configurable' });
      await seed('Outside', { [A.str]: 'combo' });
      for (const n of ['CatA', 'CatB', 'CatC', 'CatD']) {
        const res = await h.app.inject({ method: 'PATCH', url: `/api/v1/admin/catalog/products/${p[n]}`, ...admin, payload: { categoryIds: [categoryId] } });
        expect(res.statusCode, res.body).toBe(200);
      }
    });
    const F = [{ key: A.str, values: ['combo'] }];
    it('attribute + category', async () => {
      await expectSet(`${q(A.str, 'combo')}&categoryId=${categoryId}`, F, ['CatA', 'CatB', 'CatD'], { categoryId });
    });
    it('attribute + category + status', async () => {
      await expectSet(`${q(A.str, 'combo')}&categoryId=${categoryId}&status=active`, F, ['CatA', 'CatD'], { categoryId, status: 'active' });
    });
    it('attribute + category + type + status', async () => {
      await expectSet(`${q(A.str, 'combo')}&categoryId=${categoryId}&type=simple&status=inactive`, F, ['CatB'], { categoryId, type: 'simple', status: 'inactive' });
    });
    it('attribute + category + archived=only and =include', async () => {
      await expectSet(`${q(A.str, 'combo')}&categoryId=${categoryId}&archived=only`, F, ['CatC'], { categoryId, archived: 'only' });
      await expectSet(`${q(A.str, 'combo')}&categoryId=${categoryId}&archived=include`, F, ['CatA', 'CatB', 'CatC', 'CatD'], { categoryId, archived: 'include' });
    });
    it('attribute + search narrows by both', async () => {
      const res = await list(`${q(A.str, 'combo')}&q=${ap}-CatA`, admin.cookies, false);
      expect(ids(res.json() as ListBody)).toEqual([p['CatA']]);
    });
    it('page 2 continues the filtered rows and keeps the total', async () => {
      const all = (await (await list(q(A.str, 'combo'))).json()) as ListBody;
      expect(all.pagination.total).toBe(3 + 1); // CatA, CatB, CatD, Outside — archived stays out by default
      const seen: string[] = [];
      for (const page of [0, 1]) {
        const res = await h.app.inject({ method: 'GET', url: `/api/v1/admin/catalog/products?pageSize=2&page=${page}&q=${ap}&${q(A.str, 'combo')}`, ...admin });
        expect(res.statusCode, res.body).toBe(200);
        const body = res.json() as ListBody;
        expect(body.pagination.total).toBe(4);
        expect(body.data).toHaveLength(2);
        seen.push(...body.data.map((r) => r.id));
      }
      expect(new Set(seen).size).toBe(4);
      expect([...seen].sort()).toEqual(ids(all));
      const beyond = await h.app.inject({ method: 'GET', url: `/api/v1/admin/catalog/products?pageSize=2&page=2&q=${ap}&${q(A.str, 'combo')}`, ...admin });
      expect((beyond.json() as ListBody).data).toHaveLength(0);
      expect((beyond.json() as ListBody).pagination.total).toBe(4);
    });
  });

  describe('an administrator who handles quotes and has no category mapping sees nothing', () => {
    it('product-level and variant-level filters answer an empty list, total 0 and no ids', async () => {
      for (const [query, filters] of [
        [q(A.str, 'combo'), [{ key: A.str, values: ['combo'] }]],
        [q(A.size, 'l'), [{ key: A.size, values: ['l'] }]],
        ['', []],
      ] as Array<[string, Filters]>) {
        const res = await list(query, unmapped.cookies);
        expect(res.statusCode, res.body).toBe(200);
        const body = res.json() as ListBody;
        expect(body.data, query).toEqual([]);
        expect(body.pagination.total, query).toBe(0);
        const r = await resolve(filters.length ? { attributeFilters: filters } : {}, unmapped.cookies);
        expect(r.statusCode, r.body).toBe(200);
        expect((r.json() as { data: { productIds: string[]; total: number } }).data).toEqual({ productIds: [], total: 0 });
      }
    });

    // Review fix round 1 (finding 4) — the filter is validated before the empty answer, so an invalid one
    // is the same 400 anyone gets, and the answer says nothing about products.
    it.each([
      ['a key that is not filterable', `filter[attr.${k}_missing]=x`, [{ key: `${k}_missing`, values: ['x'] }]],
      ['a bad number', q(A.num, '0x10'), [{ key: A.num, values: ['0x10'] }]],
      ['a value that is not an option, variant-level', q(A.size, 'xl'), [{ key: A.size, values: ['xl'] }]],
    ] as Array<[string, string, Filters]>)('%s → the same 400 as for an administrator who sees everything', async (_label, query, filters) => {
      const everyone = await list(query);
      const none = await list(query, unmapped.cookies);
      expect(everyone.statusCode, everyone.body).toBe(400);
      expect(none.statusCode, none.body).toBe(400);
      const strip = (body: string) => {
        const { requestId: _r, ...rest } = (JSON.parse(body) as { error: Record<string, unknown> }).error;
        return rest;
      };
      expect(strip(none.body)).toEqual(strip(everyone.body));
      const resolvedEveryone = await resolve({ attributeFilters: filters });
      const resolvedNone = await resolve({ attributeFilters: filters }, unmapped.cookies);
      expect(resolvedNone.statusCode, resolvedNone.body).toBe(400);
      expect(strip(resolvedNone.body)).toEqual(strip(resolvedEveryone.body));
    });
  });
});
