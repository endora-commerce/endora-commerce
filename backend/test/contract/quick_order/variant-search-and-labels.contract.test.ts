import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CATALOG_QUICK_SEARCH_VARIANTS_MAX } from '@endora-commerce/contracts';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { createAttributeFixture, SEED_PRODUCT_101_ID } from '../../helpers/seed-catalog.js';
import { TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';

/**
 * Issue #3855 — the quick-order search finds a variant by its SKU, and the search and the preview name a variant
 * by what it is chosen by ("Colour: Blue") in the request's language.
 */
const COOKIE = { b2b_session: 'stub-customer-session' };
const SHIRT = randomUUID();
/** A channel of two languages, with the one product on it. */
const CHANNEL_ID = randomUUID();
const CHANNEL = `vsl-${CHANNEL_ID.slice(0, 8)}`;
const PREVIEW = '/api/v1/quick-order/preview';

interface Hit {
  productId: string;
  sku: string;
  matchedOn: string[];
  variantRequired: boolean;
  variants?: Array<{ variantId: string; sku: string; label: string }>;
}

describe('quick order: variants by SKU and by name', () => {
  let h: BackendServerHandle;
  const blue = randomUUID();
  const red = randomUUID();
  const deleted = randomUUID();

  const sql = async <T>(statement: string, params: unknown[] = []): Promise<T[]> =>
    (await h.em().getConnection().execute(statement, params)) as T[];
  const addVariant = (id: string, sku: string, values: object) =>
    sql(
      `insert into "product_variants" ("id", "parent_product_id", "sku", "variant_attribute_values", "created_at", "updated_at")
       values (?, ?, ?, ?::jsonb, now(), now())`,
      [id, SHIRT, sku, JSON.stringify(values)],
    );
  const headers = (language: string) => ({ 'x-sales-channel': CHANNEL, 'accept-language': language });
  const search = async (q: string, language = 'en-US'): Promise<Hit[]> => {
    const res = await h.app.inject({
      method: 'GET',
      url: `/api/v1/quick-order/search?q=${encodeURIComponent(q)}`,
      headers: headers(language),
      cookies: COOKIE,
    });
    expect(res.statusCode, res.body).toBe(200);
    return (res.json() as { data: Hit[] }).data;
  };
  const line = (over: object) => ({ line: 1, sku: 'VSL-BLUE', productId: SHIRT, variantId: blue, resolvedVariantSku: 'VSL-BLUE', quantity: 1, ...over });
  const readBack = async (recognized: object[], language = 'en-US') => {
    const put = await h.app.inject({
      method: 'PUT',
      url: PREVIEW,
      headers: headers(language),
      cookies: COOKIE,
      payload: { recognized, rejected: [], summary: { recognizedCount: recognized.length, rejectedCount: 0, mergedCount: 0, truncated: false } },
    });
    expect(put.statusCode, put.body).toBe(200);
    expect(put.body).not.toContain('variantLabel');
    const got = await h.app.inject({ method: 'GET', url: PREVIEW, headers: headers(language), cookies: COOKIE });
    expect(got.statusCode, got.body).toBe(200);
    return (got.json() as { data: { recognized: Array<{ variantLabel?: string }> } }).data.recognized;
  };

  beforeAll(async () => {
    h = await setupBackendServer();
    await sql(
      `insert into sales_channels (id, code, name, default_language, languages, currencies, default_currency, active, created_at, updated_at)
       values (?, ?, ?::jsonb, 'en-US', '["en-US","pl-PL"]'::jsonb, '["PLN"]'::jsonb, 'PLN', true, now(), now())`,
      [CHANNEL_ID, CHANNEL, JSON.stringify({ 'en-US': 'Variants by SKU' })],
    );
    await sql(`insert into sales_channel_organizations (sales_channel_id, organization_id) values (?, ?)`, [CHANNEL_ID, TEST_ORGANIZATION_ID]);
    await sql(
      `insert into products (id, sku, slug, type, status, name, description, attribute_values, visibility, allowed_organization_ids, created_at, updated_at)
       values (?, 'VSL', 'vsl', 'configurable', 'active', 'Shirt', '', '{}'::jsonb, 'public', '[]'::jsonb, now(), now())`,
      [SHIRT],
    );
    await sql(`insert into sales_channel_products (sales_channel_id, product_id) values (?, ?)`, [CHANNEL_ID, SHIRT]);
    await createAttributeFixture(h.em(), {
      key: 'vsl_colour',
      label: { 'en-US': 'Colour', 'pl-PL': 'Kolor' },
      labelDefault: 'Colour',
      valueType: 'enum',
      isVariantAxis: true,
      options: [
        { value: 'blue', label: { 'en-US': 'Blue', 'pl-PL': 'Niebieski' }, labelDefault: 'Blue' },
        { value: 'red', label: { 'en-US': 'Red', 'pl-PL': 'Czerwony' }, labelDefault: 'Red' },
      ],
    });
    await addVariant(blue, 'VSL-BLUE', { vsl_colour: 'blue' });
    await addVariant(red, 'VSL-RED', {});
    await addVariant(deleted, 'VSL-GONE', { vsl_colour: 'red' });
    await sql(`update "product_variants" set "deleted_at" = now() where "id" = ?`, [deleted]);
  }, 60_000);

  afterAll(async () => {
    await h.app.inject({ method: 'DELETE', url: PREVIEW, headers: headers('en-US'), cookies: COOKIE });
    await sql(`delete from product_variants where parent_product_id = ?`, [SHIRT]);
    await sql(`delete from sales_channel_products where product_id = ?`, [SHIRT]);
    await sql(`delete from products where id = ?`, [SHIRT]);
    await sql(`delete from sales_channel_organizations where sales_channel_id = ?`, [CHANNEL_ID]);
    await sql(`delete from sales_channels where id = ?`, [CHANNEL_ID]);
    await teardownBackendServer(h);
  });

  it.each([
    ['en-US', 'Colour: Blue'],
    ['pl-PL', 'Kolor: Niebieski'],
  ])('finds a variant by a part of its SKU in any letter case, and names it (%s)', async (language, label) => {
    const hits = await search('vsl-bl', language);
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatchObject({ productId: SHIRT, sku: 'VSL', variantRequired: true, matchedOn: ['sku'] });
    expect(hits[0]!.variants).toEqual([{ variantId: blue, sku: 'VSL-BLUE', label }]);
  });

  it('names a variant without named values by its SKU', async () => {
    expect((await search('VSL-RED'))[0]!.variants).toEqual([{ variantId: red, sku: 'VSL-RED', label: 'VSL-RED' }]);
  });

  it('names no variant while the text is a part of the product’s own SKU', async () => {
    const hit = (await search('VSL')).find((candidate) => candidate.productId === SHIRT);
    expect(hit).toMatchObject({ variantRequired: true });
    expect(hit).not.toHaveProperty('variants');
  });

  it('does not find a deleted variant, or a leftover variant of a product no longer sold in variants', async () => {
    expect(await search('VSL-GONE')).toEqual([]);
    await sql(`update "products" set "type" = 'simple' where "id" = ?`, [SHIRT]);
    try {
      expect(await search('VSL-BLUE')).toEqual([]);
    } finally {
      await sql(`update "products" set "type" = 'configurable' where "id" = ?`, [SHIRT]);
    }
  });

  it('names at most ten variants of a product', async () => {
    const more = Array.from({ length: CATALOG_QUICK_SEARCH_VARIANTS_MAX + 2 }, () => randomUUID());
    for (const [index, id] of more.entries()) await addVariant(id, `VSL-MANY-${String(index).padStart(2, '0')}`, {});
    try {
      const { variants } = (await search('VSL-MANY'))[0]!;
      expect(variants).toHaveLength(CATALOG_QUICK_SEARCH_VARIANTS_MAX);
      expect(variants![0]!.sku).toBe('VSL-MANY-00');
    } finally {
      await sql(`delete from "product_variants" where "sku" like 'VSL-MANY-%'`);
    }
  });

  it('labels a variant’s line of the preview in the language it is read in, and keeps no label', async () => {
    const stored = [line({ variantLabel: 'sent back' }), line({ line: 2, sku: 'SIMPLE', productId: SEED_PRODUCT_101_ID, variantId: null, resolvedVariantSku: null })];
    const english = await readBack(stored);
    expect(english[0]).toMatchObject({ variantLabel: 'Colour: Blue' });
    expect(english[1]).not.toHaveProperty('variantLabel');
    expect((await readBack(stored, 'pl-PL'))[0]).toMatchObject({ variantLabel: 'Kolor: Niebieski' });
  });

  it('labels no line whose SKU does not name its variant, or whose product the buyer is not shown', async () => {
    expect((await readBack([line({ sku: 'VSL', resolvedVariantSku: 'VSL-RED' })]))[0]).not.toHaveProperty('variantLabel');
    await sql(`update "products" set "visibility" = 'organization_restricted' where "id" = ?`, [SHIRT]);
    try {
      expect((await readBack([line({})]))[0]).not.toHaveProperty('variantLabel');
      expect(await search('VSL-BLUE')).toEqual([]);
    } finally {
      await sql(`update "products" set "visibility" = 'public' where "id" = ?`, [SHIRT]);
    }
  });
});
