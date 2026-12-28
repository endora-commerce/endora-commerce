import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { adminProductVariantsResponseSchema, type AdminProductVariantProblems, type CatalogProductCommandPort } from '@endora-commerce/contracts';
import { createAttributeFixture } from '@endora-commerce/demo-composition';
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
