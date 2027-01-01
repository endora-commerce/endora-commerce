import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';

/**
 * Issue #3744 — these catalogue routes of the admin API read part of their request by hand until it got a
 * schema. What a request was answered then, it is answered now; what failed with a 500 is refused with a 400.
 */
const ADMIN = { b2b_session: 'stub-admin-session' };
const CATALOG = '/api/v1/admin/catalog';
const PRODUCT = '00000000-0000-4000-8000-000000000101';
const TOO_LARGE = '99999999999999999999';

interface Refusal {
  code: string;
  message: string;
  details?: { field?: string } | { path: string }[];
}

describe('the catalogue routes of the admin API answer what they answered without a schema', () => {
  let h: BackendServerHandle;
  let category: string;
  let set: string;
  let attribute: string;
  let values = 0;

  const call = (url: string, method: 'GET' | 'POST' | 'PATCH' | 'DELETE' = 'GET', payload?: object) =>
    h.app.inject({ url: `${CATALOG}${url}`, method, cookies: ADMIN, ...(payload === undefined ? {} : { payload }) });
  const answer = async (url: string, method?: 'POST' | 'PATCH', payload?: object) => {
    const res = await call(url, method, payload);
    expect([200, 201], `${url} ${JSON.stringify([method, payload])} ${res.body}`).toContain(res.statusCode);
    return res.json<{ data: Record<string, unknown> }>();
  };
  const refusal = async (url: string, method?: 'POST' | 'PATCH', payload?: object) => {
    const res = await call(url, method, payload);
    expect(res.statusCode, `${url} ${JSON.stringify([method, payload])} ${res.body}`).toBe(400);
    return res.json<{ error: Refusal }>().error;
  };
  const sameAs = async (path: string, base: string, queries: string[]) => {
    const expected = await answer(`${path}?${base}`);
    for (const query of queries) expect(await answer(`${path}?${query}`), query).toEqual(expected);
  };

  beforeAll(async () => {
    h = await setupBackendServer();
    const one = async (table: string) =>
      ((await h.em().getConnection().execute(`select id from ${table} order by id limit 1`)) as { id: string }[])[0]!.id;
    category = await one('categories');
    set = await one('attribute_sets');
    const created = await answer('/attributes', 'POST', {
      key: `described_${Date.now()}`, label: { 'en-US': 'Described' }, labelDefault: 'Described', type: 'multiselect',
      isSearchable: false, isFilterable: false, isVariantAxis: false, options: [{ value: 'a', labelDefault: 'A' }],
    });
    attribute = String(created.data['id']);
  });

  afterAll(async () => {
    await call(`/attributes/${attribute}`, 'DELETE');
    await teardownBackendServer(h);
  });

  it('the product list ignores an empty or an unknown value where it did', async () => {
    await sameAs('/products', '', [
      'status=', 'archived=', 'includeArchived=yes', 'type=x', 'type=', 'type=simple&type=simple', 'q=', 'q=%20', 'categorySlug=',
      'categoryId=%20', 'salesChannelId=', 'stock=', 'slugs=', 'page=', 'page=0', 'page=-1', 'page=0x&page=1', 'pageSize=', 'unknown=1', 'filter[x]=1',
    ]);
    await sameAs('/products', 'pageSize=1', ['pageSize=0', 'pageSize=-1', 'pageSize=1x', 'pageSize=1&pageSize=3']);
    await sameAs('/products', `categoryId=${category}`, [`categoryId=%20${category.toUpperCase()}%20`]);
    await sameAs('/products', 'archived=include', ['includeArchived=1', 'includeArchived=true']);
    await sameAs('/products', 'archived=only', ['includeArchived=1&archived=only']);
    expect((await call('/products?stock=low')).statusCode).toBe(200);
    expect((await call('/products?stock=%20out%20')).statusCode).toBe(200);
  });

  it('the product list names the first field that is wrong', async () => {
    for (const [query, message, field] of [
      ['status=draft', 'Unknown product status "draft".', 'status'],
      ['status=active&status=inactive', 'Unknown product status "active,inactive".', 'status'],
      ['archived=x&categoryId=nope', 'Unknown archived mode "x".', 'archived'],
      ['stock=x&categoryId=nope', 'Invalid product list filter "categoryId".', 'categoryId'],
      [`categoryId=${category.replaceAll('-', '')}`, 'Invalid product list filter "categoryId".', 'categoryId'],
      ['salesChannelId=nope', 'Invalid product list filter "salesChannelId".', 'salesChannelId'],
      ['stock=x&filter[attr.nope]=x', 'Invalid product list filter "stock".', 'stock'],
      ['slugs=,', 'Invalid product list filter "slugs".', 'slugs'],
      ['filter[attr.color]=', expect.stringContaining('Invalid attribute filter'), 'filter[attr]'],
    ] as const) {
      expect(await refusal(`/products?${query}`), query).toMatchObject({ code: 'VALIDATION_FAILED', message, details: { field } });
    }
    expect((await refusal('/products?filter[attr.nope]=x')).code).toBe('FILTER_NOT_ALLOWED');
  });

  it('the product list refuses what it failed on', async () => {
    for (const field of ['q', 'categorySlug', 'categoryId', 'salesChannelId', 'stock', 'slugs']) {
      expect(await refusal(`/products?${field}=a&${field}=b`), field).toMatchObject({ code: 'VALIDATION_FAILED', details: { field } });
    }
    expect((await refusal('/products?pageSize=abc')).details).toEqual({ field: 'pageSize' });
    expect((await refusal(`/products?page=${TOO_LARGE}`)).details).toEqual({ field: 'page' });
  });

  it('a product is read in any channel and language the request names', async () => {
    const path = `/products/${PRODUCT}`;
    await sameAs(path, '', ['unknown=1', 'includeOverridesMap=', 'includeOverridesMap=1', 'includeOverridesMap=true&includeOverridesMap=true']);
    expect((await answer(path)).data).not.toHaveProperty('overrides');
    for (const query of ['channelId=', 'channelId=nope', 'languageCode=zz', 'languageCode=pl-PL&languageCode=en-US']) await answer(`${path}?${query}`);
    expect((await refusal('/products/nope?extensions=BAD!')).details).toMatchObject([{ path: 'extensions' }]);
  });

  it('the links of a product and the attributes by flag refuse an unknown name', async () => {
    await sameAs(`/products/${PRODUCT}/links`, '', ['kind=', 'unknown=1']);
    for (const query of ['kind=zz', 'kind=related&kind=up_sell']) {
      expect(await refusal(`/products/${PRODUCT}/links?${query}`)).toMatchObject({ code: 'VALIDATION_FAILED', details: [{ path: 'kind' }] });
    }
    for (const query of ['', 'flag=', 'flag=nope', 'flag=isSearchable&flag=isSearchable']) {
      const error = await refusal(`/attributes/by-flag?${query}`);
      expect(error.message).toMatch(/^flag must be one of isSearchable, isFilterable, .*isMassEditable$/);
      expect(error.details).toBeUndefined();
    }
    await sameAs('/attributes/by-flag', 'flag=isSearchable', ['flag=isSearchable&unknown=1']);
  });

  it('the preview of a scope change says which field it cannot read, and the attribute comes first', async () => {
    const path = `/attributes/${attribute}/scope-change-preview`;
    await sameAs(path, '', ['scopable=true', 'valueType=string', 'unknown=1']);
    for (const query of ['scopable=', 'scopable=1', 'scopable=true&scopable=true', 'scopable=x&valueType=zz']) {
      expect(await refusal(`${path}?${query}`)).toMatchObject({ message: '"scopable" must be "true" or "false".', details: { field: 'scopable' } });
    }
    expect(await refusal(`${path}?valueType=`)).toMatchObject({
      message: '"valueType" is not an attribute value type.', details: { field: 'valueType' },
    });
    expect((await call('/attributes/nope/scope-change-preview?scopable=x')).statusCode).toBe(404);
  });

  it('the bulk operations take any page, and name the one they used', async () => {
    await sameAs('/bulk-operations', '', ['status=', 'status=nope', 'limit=', 'limit=abc', 'offset=', 'offset=abc', 'offset=-2', 'limit=25&limit=2']);
    await sameAs('/bulk-operations', 'status=completed', ['status=completed&status=nope']);
    for (const [query, limit] of [['limit=0', 1], ['limit=2abc', 2], ['limit=999', 100]] as const) {
      expect(await answer(`/bulk-operations?${query}`)).toMatchObject({ pagination: { limit } });
    }
    expect((await refusal(`/bulk-operations?offset=${TOO_LARGE}`)).details).toMatchObject([{ path: 'offset' }]);
  });

  it('the preview of a set takes a body without one, and refuses what is no id', async () => {
    const path = `/products/${PRODUCT}/attribute-set-preview`;
    const without = await answer(path, 'POST', { targetSetId: null });
    for (const body of [undefined, {}, [], { targetSetId: '' }, { targetSetId: 0 }, { targetSetId: false }, { targetSetId: randomUUID() }]) {
      expect(await answer(path, 'POST', body), JSON.stringify(body)).toEqual(without);
    }
    const withSet = await answer(path, 'POST', { targetSetId: set });
    for (const targetSetId of [set.toUpperCase(), set.replaceAll('-', ''), [set]]) {
      expect(await answer(path, 'POST', { targetSetId }), String(targetSetId)).toEqual(withSet);
    }
    for (const targetSetId of ['nope', 5, { a: 1 }]) {
      expect((await refusal(path, 'POST', { targetSetId })).details).toMatchObject([{ path: 'targetSetId' }]);
    }
    expect((await call(`/products/${randomUUID()}/attribute-set-preview`, 'POST', { targetSetId: 'nope' })).statusCode).toBe(404);
  });

  it('an option is written as before, and comes back as it is stored', async () => {
    const path = `/attributes/${attribute}/options`;
    const add = (fields: object) => answer(path, 'POST', { value: `v${values++}`, labelDefault: 'L', ...fields });
    for (const [fields, stored] of [
      [{ labelDefault: '', unknown: 1 }, { labelDefault: '' }],
      [{ label: { pl: 5 } }, { label: { pl: 5 } }],
      [{ isDefault: null }, { isDefault: false }],
      [{ isDefault: 'x' }, { isDefault: true }],
      [{ sortOrder: '7' }, { sortOrder: 7 }],
      [{ sortOrder: 1.5 }, { sortOrder: 2 }],
      [{ sortOrder: -1.5 }, { sortOrder: -2 }],
    ]) {
      expect((await add(fields!)).data, JSON.stringify(fields)).toMatchObject(stored!);
    }
    const last = (await add({})).data;
    expect((await add({ sortOrder: null })).data['sortOrder']).toBe(Number(last['sortOrder']) + 1);

    const option = `${path}/${String(last['id'])}`;
    for (const body of [{}, [], { value: 'other' }, { unknown: 1 }]) {
      expect((await answer(option, 'PATCH', body)).data, JSON.stringify(body)).toMatchObject({ value: last['value'], labelDefault: 'L' });
    }
    expect((await answer(option, 'PATCH', { isDefault: 0, sortOrder: '7', label: {}, labelDefault: '' })).data).toMatchObject({
      isDefault: false, sortOrder: 7, label: {}, labelDefault: '',
    });
  });

  it('a default is read alike when an option is added and when it is changed', async () => {
    const path = `/attributes/${attribute}/options`;
    const add = (isDefault: unknown) => answer(path, 'POST', { value: `v${values++}`, labelDefault: 'L', isDefault });
    const option = `${path}/${String((await add(false)).data['id'])}`;
    for (const [sent, stored] of [
      [true, true], [1, true], ['true', true], ['1', true], [false, false], [0, false], ['false', false], ['0', false],
    ] as const) {
      const [added, before] = [await add(sent), await answer(option, 'PATCH', { isDefault: !stored })];
      expect([added.data['isDefault'], before.data['isDefault']], `added ${JSON.stringify(sent)}`).toEqual([stored, !stored]);
      expect((await answer(option, 'PATCH', { isDefault: sent })).data['isDefault'], `changed ${JSON.stringify(sent)}`).toBe(stored);
      const rows = (await h.em().getConnection().execute('select is_default from custom_field_options where id in (?, ?)', [
        added.data['id'], option.split('/').at(-1),
      ])) as { is_default: boolean }[];
      expect(rows, JSON.stringify(sent)).toEqual([{ is_default: stored }, { is_default: stored }]);
    }
    // These were taken on a new option, and made a change fail.
    for (const [sent, stored] of [[null, false], ['', false], ['x', true], [[], true]] as const) {
      expect((await add(sent)).data['isDefault'], JSON.stringify(sent)).toBe(stored);
      expect((await refusal(option, 'PATCH', { isDefault: sent })).details, JSON.stringify(sent)).toMatchObject([{ path: 'isDefault' }]);
    }
  });

  it('a body that is JSON and no object names no field', async () => {
    const path = `/attributes/${attribute}/options`;
    const { data } = await answer(path, 'POST', { value: `v${values++}`, labelDefault: 'L' });
    const send = (url: string, method: 'POST' | 'PATCH', payload: string) =>
      h.app.inject({ url: `${CATALOG}${url}`, method, cookies: ADMIN, headers: { 'content-type': 'application/json' }, payload });
    for (const body of ['"x"', '5', 'true', '[1]']) {
      const changed = await send(`${path}/${String(data['id'])}`, 'PATCH', body);
      expect([changed.statusCode, changed.json()], body).toMatchObject([200, { data: { labelDefault: 'L' } }]);
      expect((await send(`/products/${PRODUCT}/attribute-set-preview`, 'POST', body)).statusCode, body).toBe(200);
    }
  });

  it('an option that cannot be stored is refused, after an unknown attribute or option', async () => {
    const path = `/attributes/${attribute}/options`;
    const option = `${path}/${String((await answer(path, 'POST', { value: `v${values++}`, labelDefault: 'L' })).data['id'])}`;
    for (const body of [undefined, [], { labelDefault: 'L' }, { value: 5, labelDefault: 'L' }, { value: 'n' }, { value: 'n', labelDefault: 7 }]) {
      expect((await refusal(path, 'POST', body)).code, JSON.stringify(body)).toBe('VALIDATION_FAILED');
    }
    expect((await refusal(path, 'POST', { value: 'Bad!', labelDefault: 'L' })).message).toBe('invalid_option_value: Bad!');
    for (const [field, wrong] of Object.entries({
      labelDefault: ['x'.repeat(201), null, 7],
      sortOrder: ['x', '', 3e9, [], true],
    })) {
      for (const value of wrong) {
        const details = [{ path: field }];
        expect((await refusal(path, 'POST', { value: 'n', labelDefault: 'L', [field]: value })).details, `${field} ${String(value)}`).toMatchObject(details);
        expect((await refusal(option, 'PATCH', { [field]: value })).details, `${field} ${String(value)}`).toMatchObject(details);
      }
    }
    for (const body of [undefined, { label: null }, { sortOrder: null }]) {
      expect((await refusal(option, 'PATCH', body)).code, JSON.stringify(body)).toBe('VALIDATION_FAILED');
    }
    expect((await call('/attributes/nope/options', 'POST', {})).statusCode).toBe(404);
    expect((await call(`${path}/nope`, 'PATCH', { labelDefault: 7 })).statusCode).toBe(404);
  });

  it('the API description names what each request accepts', async () => {
    const document = (await h.app.inject({ url: '/api/v1/_openapi.json', cookies: ADMIN })).json<{
      paths: Record<string, Record<string, { parameters?: { name: string; in: string; description?: string }[]; requestBody?: unknown }>>;
    }>();
    const query = (path: string, verb = 'get') =>
      (document.paths[`${CATALOG}${path}`]?.[verb]?.parameters ?? []).filter((one) => one.in === 'query');
    const names = (path: string, verb?: string) => query(path, verb).map((one) => one.name);
    expect(names('/products')).toEqual([
      'status', 'archived', 'includeArchived', 'type', 'q', 'categorySlug', 'categoryId', 'salesChannelId', 'stock', 'slugs', 'page', 'pageSize',
    ]);
    expect(query('/products').find((one) => one.name === 'categoryId')?.description).toContain('filter[attr.<key>]');
    expect(names('/products/{id}')).toEqual(['extensions', 'channelId', 'languageCode', 'includeOverridesMap']);
    expect(names('/products/{id}/links')).toEqual(['kind']);
    expect(names('/products/{productId}/gallery', 'post')).toEqual(['replace']);
    expect(names('/bulk-operations')).toEqual(['status', 'limit', 'offset']);
    expect(names('/attributes/by-flag')).toEqual(['flag']);
    expect(names('/attributes/{idOrKey}/scope-change-preview')).toEqual(['scopable', 'valueType']);
    const body = (path: string, verb: string) => JSON.stringify(document.paths[`${CATALOG}${path}`]?.[verb]?.requestBody);
    expect(body('/products/{id}/attribute-set-preview', 'post')).toContain('targetSetId');
    for (const [path, verb] of [['', 'post'], ['/{optionId}', 'patch']] as const) {
      for (const field of ['label', 'labelDefault', 'isDefault', 'sortOrder']) {
        expect(body(`/attributes/{attributeId}/options${path}`, verb)).toContain(`"${field}"`);
      }
    }
  });
});
