import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { setupPricingFixture, type PricingFixture } from '../../helpers/pricing-fixture.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';

/**
 * Issue #3744 — these price routes read part of their request by hand until it got a schema. What a
 * request was answered then, it is answered now: each pair below names two requests with one answer.
 */
const ADMIN = { b2b_session: 'stub-admin-session' };
const BOOKS = '/api/v1/admin/price-books';
const OVERRIDES = '/api/v1/admin/pricing/display-mode-overrides';

/** Queries of the resolved price with one answer, for a product with a price for 1 to 9 and one from 10. */
const SAME_PRICE: [string, string][] = [
  ...['quantity=', 'quantity=abc', 'quantity=0', 'quantity=-3', 'quantity=10&quantity=2', 'unknown=1', 'currency=', 'currency=pln']
    .map((query): [string, string] => [query, 'quantity=1']),
  ...['quantity=10.5', 'quantity=1e1', 'quantity=%2010%20', 'quantity=Infinity', 'quantity=99999999999999999999999']
    .map((query): [string, string] => [query, 'quantity=10']),
];

describe('the price routes answer what they answered without a schema', () => {
  let h: BackendServerHandle;
  let f: PricingFixture;
  let book: { id: string };
  let labelled: string[];

  const call = (url: string, options: { method?: 'POST' | 'PUT'; payload?: object; headers?: Record<string, string> } = {}) =>
    h.app.inject({ url, cookies: ADMIN, ...options });
  const json = async (url: string, options?: Parameters<typeof call>[1]) => {
    const res = await call(url, options);
    expect(res.statusCode, res.body).toBe(200);
    return res.json<unknown>();
  };
  const priceUrl = (productId: string, query: string) => `/api/v1/storefront/products/${productId}/resolved-price?${query}`;
  const price = (productId: string, query: string) => json(priceUrl(productId, query), { headers: { 'x-sales-channel': f.channels.CH2.code } });
  const refusal = (url: string, options?: Parameters<typeof call>[1]) =>
    call(url, { headers: { 'x-sales-channel': f.channels.CH2.code }, ...options }).then((res) => {
      expect(res.statusCode, res.body).toBe(400);
      return res.json<{ error: { code: string; details?: { path: string }[] } }>().error;
    });

  beforeAll(async () => {
    h = await setupBackendServer();
    f = await setupPricingFixture(h);
    const { P1, P2, P5 } = f.products;
    for (const product of [P1, P5]) {
      await h.em().getConnection().execute('insert into sales_channel_products (sales_channel_id, product_id) values (?, ?)', [f.channels.CH2.id, product.id]);
    }
    book = await f.book({
      name: 'described requests',
      audience: 'everyone',
      activate: true,
      rows: [{ product: P1, fixed: '90' }, { attribute: ['color', 'blue'], percent: '-5' }],
    });
    await json(`${BOOKS}/base-prices/${P1.id}`, {
      method: 'PUT',
      payload: { byCurrency: { PLN: { product: [{ minQuantity: 1, maxQuantity: 9, amount: '100' }, { minQuantity: 10, amount: '80' }] } } },
    });
    await json(`${OVERRIDES}/product/${P2.id}`, { method: 'PUT', payload: { mode: 'net_only' } });
    await json(`${OVERRIDES}/category/${f.categories.bolts}`, { method: 'PUT', payload: { mode: 'net_only' } });
    const changes = await json(`${BOOKS}/${book.id}/price-history`) as { data: { id: string }[] };
    labelled = ['rows', 'lines', `price-history/${changes.data[0]!.id}/lines`].map((path) => `${BOOKS}/${book.id}/${path}`);
    labelled.push(`${BOOKS}/targets/attributes`);
  });

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  it('labels in the language asked for, and otherwise in the default one or the administrator’s own', async () => {
    for (const url of labelled) {
      const [pl, en] = [await json(`${url}?lang=pl`), await json(`${url}?lang=en`)];
      expect(pl, url).not.toEqual(en);
      expect(await json(`${url}?lang=pl-PL`), url).toEqual(pl);
      for (const query of ['', '?lang=', '?lang=nope', '?lang=EN', '?lang=pl&lang=en', '?unknown=1']) {
        expect(await json(`${url}${query}`), url + query).toEqual(en);
      }
    }
  });

  it('takes any language for the history of a product and for the explanation of a price', async () => {
    const payload = { buyer: {}, lines: [{ key: 'a', productId: f.products.P1.id, quantity: 1 }] };
    const history = `${BOOKS}/${book.id}/price-history/products/${f.products.P1.id}`;
    for (const query of ['', '?lang=pl', '?lang=', '?lang=nope', '?lang=pl&lang=en']) {
      await json(`${history}${query}`);
      await json(`${BOOKS}/resolve${query}`, { method: 'POST', payload });
    }
    expect((await refusal(`${history}?limit=0&lang=pl`)).code).toBe('VALIDATION_FAILED');
  });

  it('lists the overrides of one scope, of several and of none that exists', async () => {
    const count = async (query: string) => (await json(`${OVERRIDES}${query}`) as { data: { items: unknown[] } }).data.items.length;
    const all = await count('');
    const products = await count('?scope=product');
    expect(products).toBeGreaterThan(0);
    expect(products).toBeLessThan(all);
    expect(await count('?scope=')).toBe(all);
    expect(await count('?scope=product&scope=product')).toBe(products);
    expect(await count('?scope=product&scope=category')).toBe(products + (await count('?scope=category')));
    expect(await count('?scope=nope')).toBe(0);
  });

  it('has prices that tell two quantities, currencies and variants apart', async () => {
    const { P1, P5 } = f.products;
    expect(await price(P1.id, 'quantity=10')).not.toEqual(await price(P1.id, 'quantity=1'));
    expect(await price(P1.id, 'currency=nope')).not.toEqual(await price(P1.id, ''));
    expect(await price(P5.id, `variantId=${f.variants.P5r}`)).not.toEqual(await price(P5.id, ''));
  });

  it.each(SAME_PRICE)('the price at ?%s is the one at ?%s', async (asked, same) => {
    expect(await price(f.products.P1.id, asked)).toEqual(await price(f.products.P1.id, same));
  });

  it('a repeated variant is no variant, and one is known however its id is written', async () => {
    const { P5 } = f.products;
    const variant = f.variants.P5r;
    expect(await price(P5.id, `variantId=${variant}&variantId=${f.variants.P5b}`)).toEqual(await price(P5.id, ''));
    for (const id of [variant.toUpperCase(), variant.replaceAll('-', '')]) {
      expect(await price(P5.id, `variantId=${id}`), id).toEqual(await price(P5.id, `variantId=${variant}`));
    }
  });

  it.each([['currency=PLN&currency=EUR', 'currency'], ['variantId=', 'variantId'], ['variantId=nope', 'variantId']])(
    'the price at ?%s is refused, not a server error',
    async (query, path) => {
      expect(await refusal(priceUrl(f.products.P1.id, query))).toMatchObject({ code: 'VALIDATION_FAILED', details: [{ path }] });
      const unknown = await call(priceUrl('00000000-0000-4000-8000-00000000ffff', query), { headers: { 'x-sales-channel': f.channels.CH2.code } });
      expect(unknown.statusCode).toBe(404);
    },
  );

  it('writes nothing on a dry run, and only `true` and `1` ask for one', async () => {
    const url = `${BOOKS}/base-prices/${f.products.P2.id}`;
    const payload = { byCurrency: { PLN: { product: [{ minQuantity: 1, amount: '100' }] } } };
    for (const query of ['?dryRun=true', '?dryRun=1']) {
      expect(await json(`${url}${query}`, { method: 'PUT', payload })).toEqual({ data: { valid: true } });
    }
    for (const query of ['', '?dryRun=yes', '?dryRun=1&dryRun=1']) {
      expect(await json(`${url}${query}`, { method: 'PUT', payload })).not.toEqual({ data: { valid: true } });
    }
  });

  it('a write of rows names the version of the book in its body or in If-Match; a dry run may leave it out', async () => {
    const url = `${BOOKS}/${book.id}/rows`;
    const put = (query: string, payload: object, headers: Record<string, string> = {}) =>
      call(`${url}${query}`, { method: 'PUT', payload, headers }).then((res) => [res.statusCode, res.json<{ error?: { code: string } }>().error?.code]);
    expect(await put('?dryRun=true', {})).toEqual([200, undefined]);
    expect(await put('?dryRun=1', { upsert: [{}], other: 1 })).toEqual([200, undefined]);
    expect(await put('', { expectedVersion: 999 })).toEqual([409, 'PRICE_BOOK_STALE']);
    expect(await put('', {}, { 'if-match': '"999"' })).toEqual([409, 'PRICE_BOOK_STALE']);
    for (const query of ['', '?dryRun=', '?dryRun=yes', '?dryRun=true&dryRun=true']) {
      expect(await put(query, {}), query).toEqual([400, 'VALIDATION_FAILED']);
    }
    for (const payload of [[], { upsert: 5 }, { expectedVersion: '1' }, { expectedVersion: 0 }, { mode: 'nope' }]) {
      expect(await put('?dryRun=true', payload), JSON.stringify(payload)).toEqual([400, 'VALIDATION_FAILED']);
    }
  });

  it('the API description lists what each of them accepts', async () => {
    type Operation = { parameters?: { name: string; in: string; required: boolean }[]; requestBody?: object; 'x-request-described'?: false };
    const { paths } = await json('/api/v1/_openapi.json') as { paths: Record<string, Record<string, Operation>> };
    const query = (path: string, method = 'get') => {
      const operation = paths[path]![method]!;
      expect(operation['x-request-described'], path).toBeUndefined();
      return (operation.parameters ?? []).filter((field) => field.in === 'query' && !field.required).map((field) => field.name).sort().join(' ');
    };
    expect(query(`${BOOKS}/{id}/rows`)).toBe('attributeKey categoryId lang page pageSize productId search selectionKind variantId');
    expect(query(`${BOOKS}/{id}/lines`)).toBe('kind lang page pageSize search');
    expect(query(`${BOOKS}/{id}/price-history/products/{productId}`)).toBe('cursor lang limit');
    expect(query(`${BOOKS}/{id}/price-history/{changeId}/lines`)).toBe('cursor lang limit');
    expect(query(`${BOOKS}/targets/attributes`)).toBe('lang');
    expect(query(`${BOOKS}/resolve`, 'post')).toBe('lang');
    expect(query(`${BOOKS}/{id}/rows`, 'put')).toBe('dryRun');
    expect(paths[`${BOOKS}/{id}/rows`]!['put']!.requestBody).toBeDefined();
    expect(query(`${BOOKS}/base-prices/{productId}`, 'put')).toBe('dryRun');
    expect(query(OVERRIDES)).toBe('scope');
    expect(query('/api/v1/storefront/products/{id}/resolved-price')).toBe('currency quantity variantId');
  });
});
