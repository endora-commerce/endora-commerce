import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { adminProductVariantsResponseSchema, type AdminProductVariantProblems, type CatalogProductCommandPort, type CustomFieldDefinitionReadPort } from '@endora-commerce/contracts';
import { createAttributeFixture } from '@endora-commerce/demo-composition';
import type { CommandBus } from '@endora-commerce/platform/commands';
import { withSystemScopeActingFor } from '@endora-commerce/platform/tenancy';
import { TEST_ADMIN_ID } from '../../helpers/test-actors.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';

/**
 * Issue #3579 — which values a variant may have: over the admin API, where two variants with the same
 * values are refused, and over the command port, where a connector may pass through them.
 */
const ADMIN = { b2b_session: 'stub-admin-session' };
const PRODUCTS = '/api/v1/admin/catalog/products';
const NONE: AdminProductVariantProblems = { missingAxes: [], wrongValues: [], unknownKeys: [], sameValuesAs: [] };

describe('the values of a variant (issue #3579)', () => {
  let h: BackendServerHandle;
  const RUN = randomUUID().slice(0, 6);
  const COLOUR = `colour_${RUN}`;
  const SIZE = `size_${RUN}`;
  const BRAND = `brand_${RUN}`;
  let setId = '';
  let seq = 0;

  const call = async (method: 'GET' | 'POST' | 'PATCH', url: string, payload?: object) => {
    const res = await h.app.inject({ method, url, cookies: ADMIN, ...(payload ? { payload } : {}) });
    return { status: res.statusCode, body: res.json() as { data: never; error: { code: string; message: string; details: unknown } } };
  };
  const port = () => (h.container.cradle as never as { catalogProductCommandPort: CatalogProductCommandPort }).catalogProductCommandPort;
  const runAsSystem = <T>(work: () => Promise<T>): Promise<T> => withSystemScopeActingFor(TEST_ADMIN_ID, 'test: variant values', work);
  const sku = () => `VV-${RUN}-${(seq += 1)}`;

  beforeAll(async () => {
    h = await setupBackendServer();
    const em = h.em().fork();
    setId = randomUUID();
    await em.execute(
      `insert into attribute_sets (id, code, name, is_system, created_at, updated_at) values (?, ?, ?::jsonb, false, now(), now())`,
      [setId, `set_${RUN}`, JSON.stringify({ 'en-US': `Set ${RUN}` })],
    );
    for (const [position, attribute] of [
      { key: COLOUR, isVariantAxis: true, options: [{ value: 'red' }, { value: 'blue' }] },
      { key: SIZE, isVariantAxis: true, options: [{ value: 's' }, { value: 'm' }] },
      { key: BRAND, isVariantAxis: false, options: [{ value: 'acme' }] },
    ].entries()) {
      const { definition } = await createAttributeFixture(em, { ...attribute, label: {}, labelDefault: attribute.key, valueType: 'enum' });
      await em.execute(
        `insert into attribute_set_attributes (attribute_set_id, custom_field_definition_id, position) values (?, ?, ?)`,
        [setId, definition.id, position],
      );
    }
  });
  afterAll(async () => {
    await teardownBackendServer(h);
  });

  async function product(): Promise<string> {
    const { status, body } = await call('POST', PRODUCTS, {
      sku: sku(), type: 'configurable', name: `Shirt ${seq}`, description: '', categoryIds: [], attributeValues: {}, attributeSetId: setId, visibility: 'public',
    });
    expect(status, JSON.stringify(body)).toBe(201);
    return (body.data as { id: string }).id;
  }
  const create = (productId: string, variantAttributeValues: object) =>
    call('POST', `${PRODUCTS}/${productId}/variants`, { sku: sku(), variantAttributeValues });
  async function created(productId: string, values: object): Promise<string> {
    const { status, body } = await create(productId, values);
    expect(status, JSON.stringify(body)).toBe(201);
    return (body.data as { id: string }).id;
  }
  const update = (productId: string, variantId: string, body: object) => call('PATCH', `${PRODUCTS}/${productId}/variants/${variantId}`, body);
  async function problems(productId: string): Promise<Record<string, AdminProductVariantProblems>> {
    const { body } = await call('GET', `${PRODUCTS}/${productId}/variants`);
    return Object.fromEntries(adminProductVariantsResponseSchema.parse(body).data.map((variant) => [variant.id, variant.problems]));
  }

  it('refuses a key that is no variant axis of the product, and an option that does not exist', async () => {
    const id = await product();
    const variant = await created(id, { [COLOUR]: 'red', [SIZE]: 's' });
    const wrongKey = { status: 400, body: { error: { code: 'ATTRIBUTE_VALUE_REJECTED', details: { code: 'not_variant_axis', attributeKeys: BRAND } } } };
    const wrongOption = {
      status: 400,
      body: { error: { code: 'ATTRIBUTE_VALUE_REJECTED', details: { code: 'variant_value_not_allowed', attributeKey: COLOUR, value: 'green' } } },
    };
    expect(await create(id, { [COLOUR]: 'red', [BRAND]: 'acme' })).toMatchObject(wrongKey);
    expect(await create(id, { [COLOUR]: 'green' })).toMatchObject(wrongOption);
    expect(await update(id, variant, { variantAttributeValues: { [BRAND]: 'acme' } })).toMatchObject(wrongKey);
    const refused = await update(id, variant, { variantAttributeValues: { [COLOUR]: 'green' } });
    expect(refused).toMatchObject(wrongOption);
    expect(refused.body.error.message).toContain('green');

    await runAsSystem(async () => {
      await expect(port().createVariant(id, { sku: sku(), variantAttributeValues: { [BRAND]: 'acme' } })).rejects.toMatchObject({
        code: 'ATTRIBUTE_VALUE_REJECTED',
        details: { attributeKeys: BRAND },
      });
      await expect(port().updateVariant(id, variant, { variantAttributeValues: { [COLOUR]: 'green' } })).rejects.toMatchObject({
        code: 'ATTRIBUTE_VALUE_REJECTED',
        details: { attributeKey: COLOUR, value: 'green' },
      });
    });
    expect(await problems(id)).toEqual({ [variant]: NONE });
  });

  it('accepts a variant whose values come later, and marks it until they do', async () => {
    const id = await product();
    const [empty, half] = [await created(id, {}), await created(id, { [COLOUR]: 'red' })];
    await created(id, { [COLOUR]: 'red' });
    expect(await problems(id)).toMatchObject({
      [empty]: { ...NONE, missingAxes: [COLOUR, SIZE] },
      [half]: { ...NONE, missingAxes: [SIZE] },
    });
    expect((await update(id, half, { variantAttributeValues: { [COLOUR]: 'red', [SIZE]: 'm' } })).status).toBe(200);
    expect(await problems(id)).toMatchObject({ [half]: NONE });
  });

  it('refuses the values of another complete variant over the API', async () => {
    const id = await product();
    const small = await created(id, { [COLOUR]: 'red', [SIZE]: 's' });
    const medium = await created(id, { [SIZE]: 'm', [COLOUR]: 'red' });
    const taken = { status: 409, body: { error: { code: 'VARIANT_COMBINATION_EXISTS' } } };
    expect(await create(id, { [SIZE]: 's', [COLOUR]: 'red' })).toMatchObject(taken);
    expect(await update(id, medium, { variantAttributeValues: { [COLOUR]: 'red', [SIZE]: 's' } })).toMatchObject(taken);
    // Its own values, and a write of something else, are no conflict.
    expect((await update(id, small, { variantAttributeValues: { [COLOUR]: 'red', [SIZE]: 's' }, stockLevel: 3 })).status).toBe(200);
    // Another product may have them.
    await created(await product(), { [COLOUR]: 'red', [SIZE]: 's' });
  });

  it('refuses the second of two writes with the same values at the same moment', async () => {
    const id = await product();
    const answers = await Promise.all([1, 2, 3, 4].map(() => create(id, { [COLOUR]: 'blue', [SIZE]: 's' })));
    expect(answers.map((answer) => answer.status).sort()).toEqual([201, 409, 409, 409]);
  });

  it('lets a connector exchange the values of two variants, marking both in between', async () => {
    const id = await product();
    const [a, b] = [await created(id, { [COLOUR]: 'red', [SIZE]: 's' }), await created(id, { [COLOUR]: 'blue', [SIZE]: 's' })];
    await runAsSystem(() => port().updateVariant(id, a, { variantAttributeValues: { [COLOUR]: 'blue', [SIZE]: 's' } }));
    expect(await problems(id)).toEqual({ [a]: { ...NONE, sameValuesAs: [b] }, [b]: { ...NONE, sameValuesAs: [a] } });
    await runAsSystem(() => port().updateVariant(id, b, { variantAttributeValues: { [COLOUR]: 'red', [SIZE]: 's' } }));
    expect(await problems(id)).toEqual({ [a]: NONE, [b]: NONE });
  });

  it('the shop offers only the variants a buyer can tell apart, and all of them when there is no such one', async () => {
    const [channel] = await h.em().execute<Array<{ id: string }>>(`select id from sales_channels where code = 'pl_retail'`);
    const id = await product();
    await h.em().execute(
      `insert into sales_channel_products (product_id, sales_channel_id) values (?, ?) on conflict do nothing`,
      [id, channel!.id],
    );
    const [row] = await h.em().execute<Array<{ slug: string }>>(`update products set status = 'active' where id = ? returning slug`, [id]);
    const offered = async () => {
      const res = await h.app.inject({ method: 'GET', url: `/api/v1/catalog/products/${row!.slug}`, headers: { 'x-sales-channel': 'pl_retail' } });
      expect(res.statusCode, res.body).toBe(200);
      const { variants } = (res.json() as { data: { variants: Array<{ id: string; offered: boolean }> } }).data;
      return variants.filter((variant) => variant.offered).map((variant) => variant.id).sort();
    };
    const half = await created(id, { [COLOUR]: 'red' });
    const twins = [await created(id, { [COLOUR]: 'red', [SIZE]: 's' }), await created(id, { [COLOUR]: 'red', [SIZE]: 'm' })];
    await h.em().execute(`update product_variants set variant_attribute_values = ?::jsonb where id = ?`, [
      JSON.stringify({ [COLOUR]: 'red', [SIZE]: 's' }),
      twins[1],
    ]);
    expect(await offered()).toEqual([half, ...twins].sort());
    const good = await created(id, { [COLOUR]: 'blue', [SIZE]: 's' });
    expect(await offered()).toEqual([good]);
  });

  it('a product whose attribute set has no variant axis refuses every value', async () => {
    const id = await product();
    const plain = randomUUID();
    await h.em().execute(
      `insert into attribute_sets (id, code, name, is_system, created_at, updated_at) values (?, ?, '{}'::jsonb, false, now(), now())`,
      [plain, `plain_${RUN}`],
    );
    await h.em().execute(`update products set attribute_set_id = ? where id = ?`, [plain, id]);
    expect(await create(id, { [COLOUR]: 'red' })).toMatchObject({ status: 400, body: { error: { details: { code: 'not_variant_axis' } } } });
    await created(id, {});
  });

  it('stores a number sent as text as the number, and a number on a text axis as its text', async () => {
    const [width, cut, set] = [`width_${RUN}`, `cut_${RUN}`, randomUUID()];
    const em = h.em().fork();
    await em.execute(
      `insert into attribute_sets (id, code, name, is_system, created_at, updated_at) values (?, ?, '{}'::jsonb, false, now(), now())`,
      [set, `numbers_${RUN}`],
    );
    for (const [position, [key, valueType]] of ([[width, 'number'], [cut, 'string']] as const).entries()) {
      const { definition } = await createAttributeFixture(em, { key, isVariantAxis: true, options: [], label: {}, labelDefault: key, valueType });
      await em.execute(
        `insert into attribute_set_attributes (attribute_set_id, custom_field_definition_id, position) values (?, ?, ?)`,
        [set, definition.id, position],
      );
    }
    const id = await product();
    await em.execute(`update products set attribute_set_id = ? where id = ?`, [set, id]);
    const stored = async (variantId: string) =>
      (await em.execute<Array<{ v: unknown }>>(`select variant_attribute_values as v from product_variants where id = ?`, [variantId]))[0]!.v;

    const variant = await created(id, { [width]: '42', [cut]: 7 });
    expect(await stored(variant)).toEqual({ [width]: 42, [cut]: '7' });
    expect(await create(id, { [width]: 42, [cut]: '7' })).toMatchObject({ status: 409, body: { error: { code: 'VARIANT_COMBINATION_EXISTS' } } });
    await runAsSystem(() => port().updateVariant(id, variant, { variantAttributeValues: { [width]: '1.5', [cut]: 7 } }));
    expect(await stored(variant)).toEqual({ [width]: 1.5, [cut]: '7' });
    expect(await create(id, { [width]: '42 cm' })).toMatchObject({ status: 400, body: { error: { details: { attributeKey: width, value: '42 cm' } } } });
  });

  it('takes an option that another process made after this one read the options', async () => {
    const id = await product();
    // Read, and with that cached here; then an option written behind the cache's back.
    expect(await create(id, { [COLOUR]: 'amber' })).toMatchObject({ status: 400 });
    await h.em().execute(
      `insert into custom_field_options (id, definition_id, value, label, label_default, sort_order, is_default, created_at, updated_at)
       select gen_random_uuid(), id, 'amber', '{}'::jsonb, 'Amber', 9, false, now(), now() from custom_field_definitions where key = ?`,
      [COLOUR],
    );
    await created(id, { [COLOUR]: 'amber', [SIZE]: 's' });
  });

  it('takes the stored values sent back when another write changes them just before this one', async () => {
    const id = await product();
    const variant = await created(id, { [COLOUR]: 'red' });
    const bus = (h.container.cradle as never as { commandBus: CommandBus }).commandBus;
    const run = bus.run.bind(bus);
    const between = vi.spyOn(bus, 'run').mockImplementationOnce(async (...args) => {
      await h.em().execute(`update product_variants set variant_attribute_values = ?::jsonb where id = ?`, [JSON.stringify({ [COLOUR]: 'blue' }), variant]);
      return run(...args);
    });
    try {
      expect(await update(id, variant, { variantAttributeValues: { [COLOUR]: 'red' } })).toMatchObject({ status: 200 });
      expect(between).toHaveBeenCalledTimes(1);
      const [row] = await h.em().execute<Array<{ v: unknown }>>(`select variant_attribute_values as v from product_variants where id = ?`, [variant]);
      expect(row!.v).toEqual({ [COLOUR]: 'red' });
    } finally {
      between.mockRestore();
    }
  });

  it('drops nobody\'s definitions however often it refuses', async () => {
    const id = await product();
    const dropped = vi.spyOn(h.customFields.cache, 'publishInvalidate');
    try {
      for (const values of [{ [COLOUR]: 'teal' }, { [BRAND]: 'acme' }, { [COLOUR]: 'teal' }]) {
        expect(await create(id, values)).toMatchObject({ status: 400 });
      }
      expect(dropped).not.toHaveBeenCalled();
      // The read that does drop them is seen here.
      await (h.container.cradle as never as { customFieldDefinitionReadPort: CustomFieldDefinitionReadPort }).customFieldDefinitionReadPort.listForEntityFresh('product');
      expect(dropped).toHaveBeenCalledTimes(1);
    } finally {
      dropped.mockRestore();
    }
  });

  it('an axis that is taken off marks the variants that use it, and leaves them on sale', async () => {
    const id = await product();
    const variant = await created(id, { [COLOUR]: 'red', [SIZE]: 's' });
    const setFlag = (on: boolean) =>
      h.em().execute(
        `update product_attributes set is_variant_axis = ? where custom_field_definition_id = (select id from custom_field_definitions where key = ?)`,
        [on, SIZE],
      );
    await setFlag(false);
    try {
      expect(await problems(id)).toEqual({ [variant]: { ...NONE, unknownKeys: [SIZE] } });
      // The value it has may stay; nothing else of the product is held up by it.
      expect((await update(id, variant, { variantAttributeValues: { [COLOUR]: 'red', [SIZE]: 's' }, stockLevel: 4 })).status).toBe(200);
      expect(await create(id, { [COLOUR]: 'blue', [SIZE]: 's' })).toMatchObject({ status: 400 });
    } finally {
      await setFlag(true);
    }
    expect(await problems(id)).toEqual({ [variant]: NONE });
  });

  it('leaves what is stored alone, marks it, and accepts it when it is sent back unchanged', async () => {
    const id = await product();
    const variant = await created(id, { [COLOUR]: 'red' });
    const stored = { [COLOUR]: 'gone', [BRAND]: 'acme' };
    await h.em().execute(`update product_variants set variant_attribute_values = ?::jsonb where id = ?`, [JSON.stringify(stored), variant]);
    expect(await problems(id)).toEqual({ [variant]: { missingAxes: [SIZE], wrongValues: [COLOUR], unknownKeys: [BRAND], sameValuesAs: [] } });
    expect((await update(id, variant, { variantAttributeValues: { ...stored, [SIZE]: 's' } })).status).toBe(200);
    expect((await update(id, variant, { variantAttributeValues: { [COLOUR]: 'red', [SIZE]: 's' } })).status).toBe(200);
    expect(await problems(id)).toEqual({ [variant]: NONE });
  });
});
