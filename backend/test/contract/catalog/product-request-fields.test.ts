import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  PRODUCT_FIELDS_WRITTEN_ELSEWHERE,
  type CatalogProductCommandPort,
  type CreateProductRequest,
} from '@endora-commerce/contracts';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';

/**
 * Issue #3600 — a product request field is written or refused, never ignored: by the admin create
 * and `PATCH`, the API-key upsert and `catalogProductCommandPort` alike. That the update writes
 * every member of its request is held by `product-update-audit.test.ts`.
 */
const cookies = { b2b_session: 'stub-admin-session' };
const OLD_URL = 'https://files.example.com/old.pdf';
const NEW_URL = 'https://files.example.com/new.pdf';
const WAREHOUSE = '00000000-0000-4000-8000-0000000d0001';

/** One value per member of the create request that differs from the column's default. */
const CREATE_VALUES = {
  sku: null, // names the row the case reads
  type: 'configurable',
  name: 'Written',
  description: 'Text',
  categoryIds: null, // `product-create-category-ids.test.ts`
  attributeValues: { color: 'red' },
  stockMode: 'numeric',
  visibility: 'logged_in_only',
  status: 'active',
  allowedOrganizationIds: [WAREHOUSE],
  attributeSetId: null, // `product-update-audit.test.ts` has a set of its own
  downloadAssetId: null, // `foreign-attach-visibility.test.ts`
  downloadUrl: null, // below: only for a virtual product
  manageStock: false,
  backorderEnabled: true,
  lowStockThreshold: 4,
  lowStockThresholdMode: 'per_warehouse',
  fulfilmentStrategy: 'default_first',
  fulfilmentStrategyWarehouseOrder: [WAREHOUSE],
  minOrderQuantity: 3,
  returnable: true,
  extensions: null, // a hooked module's values
} satisfies { [K in keyof CreateProductRequest]-?: CreateProductRequest[K] | null };

describe('a product request field is written or refused (#3600)', () => {
  let h: BackendServerHandle;
  let port: CatalogProductCommandPort;
  let token: string;

  beforeAll(async () => {
    h = await setupBackendServer();
    port = h.container.resolve<CatalogProductCommandPort>('catalogProductCommandPort');
    const key = await h.app.inject({
      method: 'POST',
      url: '/api/v1/admin/api-keys',
      payload: { name: 'Fields 3600', scopes: ['catalog:write'] },
      cookies,
    });
    token = key.json<{ data: { bearerToken: string } }>().data.bearerToken;
  });
  afterAll(async () => {
    await teardownBackendServer(h);
  });

  const body = (type = 'simple', extra: object = {}) => ({
    sku: `F3600-${randomUUID().slice(0, 12)}`,
    type,
    name: 'Before',
    description: 'Old text',
    categoryIds: [],
    attributeValues: {},
    visibility: 'public',
    ...(type === 'virtual' ? { downloadUrl: OLD_URL } : {}),
    ...extra,
  });
  const post = (payload: object) => h.app.inject({ method: 'POST', url: '/api/v1/admin/catalog/products', payload, cookies });
  const patch = (id: string, payload: object) =>
    h.app.inject({ method: 'PATCH', url: `/api/v1/admin/catalog/products/${id}`, payload, cookies });
  const put = (sku: string, payload: object) =>
    h.app.inject({
      method: 'PUT',
      url: `/api/v1/catalog/products/by-sku/${sku}`,
      payload,
      headers: { authorization: `Bearer ${token}` },
    });
  async function created(payload: object): Promise<string> {
    const res = await post(payload);
    expect(res.statusCode, res.body).toBe(201);
    return res.json<{ data: { id: string } }>().data.id;
  }
  const sql = async (query: string, params: unknown[]): Promise<Record<string, unknown>[]> =>
    h.em().getConnection().execute<Record<string, unknown>[]>(query, params);
  const row = async (id: string) => (await sql('select * from products where id = ?', [id]))[0]!;
  const errorOf = (res: { json: () => unknown }) =>
    (res.json() as { error: { code: string; message: string; details?: Record<string, unknown> } }).error;

  it('a create writes every member it accepts', async () => {
    for (const [field, value] of Object.entries(CREATE_VALUES)) {
      if (value === null) continue;
      const id = await created(body('simple', { [field]: value }));
      const column = field.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`);
      expect((await row(id))[column], field).toEqual(value);
    }
  });

  it.each([
    ['assetIds', [WAREHOUSE]],
    ['initialStock', 5],
    ['initialStock', 0],
  ] as const)('%s = %j is refused by name on every write, and nothing is written', async (field, value) => {
    const existing = body();
    const id = await created(existing);
    const sent = { name: 'After', [field]: value };
    const fresh = body('simple', sent);
    const answers = [
      await post(fresh),
      await patch(id, sent),
      await put(existing.sku, { ...existing, ...sent }),
      await put(fresh.sku, fresh),
    ];
    for (const res of answers) {
      expect(res.statusCode, res.body).toBe(422);
      const error = errorOf(res);
      expect(error.code).toBe('VALIDATION_FAILED');
      expect(error.details).toEqual({ field, endpoint: PRODUCT_FIELDS_WRITTEN_ELSEWHERE[field] });
      expect(error.message).toContain(PRODUCT_FIELDS_WRITTEN_ELSEWHERE[field]);
    }
    const refused = { statusCode: 422, code: 'VALIDATION_FAILED' };
    await expect(port.update(id, sent as never)).rejects.toMatchObject(refused);
    await expect(port.create(fresh as never)).rejects.toMatchObject(refused);
    expect((await row(id))['name']).toBe('Before');
    expect(await sql('select 1 from products where sku = ?', [fresh.sku])).toEqual([]);
  });

  it('a request without the permission is refused for that, not for its fields', async () => {
    const id = await created(body());
    const res = await h.app.inject({ method: 'PATCH', url: `/api/v1/admin/catalog/products/${id}`, payload: { initialStock: 5 } });
    expect(res.statusCode).toBe(401);
  });

  it('an empty assetIds and a null initialStock ask for nothing and are accepted', async () => {
    const nothing = { assetIds: [], initialStock: null };
    const existing = body('simple', nothing);
    const id = await created(existing);
    expect((await patch(id, { name: 'After', ...nothing })).statusCode).toBe(200);
    expect((await put(existing.sku, existing)).statusCode).toBe(200);
  });

  it('the stored type may be sent again; another one is refused', async () => {
    const existing = body();
    const id = await created(existing);
    expect((await patch(id, { type: 'simple', name: 'After' })).statusCode).toBe(200);
    for (const res of [await patch(id, { type: 'configurable' }), await put(existing.sku, { ...existing, type: 'configurable' })]) {
      expect(res.statusCode, res.body).toBe(409);
      expect(errorOf(res)).toMatchObject({ code: 'FIELD_IMMUTABLE', details: { field: 'type' } });
    }
    expect(await row(id)).toMatchObject({ type: 'simple', name: 'After' });
  });

  it('the PATCH, the upsert and the port write the download address', async () => {
    const existing = body('virtual');
    const id = await created(existing);
    expect((await patch(id, { downloadUrl: NEW_URL })).statusCode).toBe(200);
    expect((await row(id))['download_url']).toBe(NEW_URL);
    expect((await put(existing.sku, existing)).statusCode).toBe(200);
    expect((await row(id))['download_url']).toBe(OLD_URL);
    await port.update(id, { downloadUrl: NEW_URL });
    expect((await row(id))['download_url']).toBe(NEW_URL);
  });

  it('one upsert switches from the address to a file and back; the PATCH names both', async () => {
    const existing = body('virtual');
    const id = await created(existing);
    const assetId = randomUUID();
    await sql(
      `insert into "assets" ("id", "kind", "filename", "mime_type", "size_bytes", "storage_url", "visibility",
         "storage_backend", "storage_locator", "created_at", "updated_at")
       values (?, 'pdf', 'f3600.pdf', 'application/pdf', 1, ?, 'public', 'local', ?, now(), now())`,
      [assetId, `f3600/${assetId}`, `f3600/${assetId}`],
    );
    const { downloadUrl: _address, ...withoutAddress } = existing as typeof existing & { downloadUrl: string };
    expect((await put(existing.sku, { ...withoutAddress, downloadAssetId: assetId })).statusCode).toBe(200);
    expect(await row(id)).toMatchObject({ download_asset_id: assetId, download_url: null });
    expect((await put(existing.sku, existing)).statusCode).toBe(200);
    expect(await row(id)).toMatchObject({ download_asset_id: null, download_url: OLD_URL });

    const one = await patch(id, { downloadAssetId: assetId });
    expect(one.statusCode, one.body).toBe(422);
    expect(errorOf(one)).toMatchObject({ code: 'VALIDATION_FAILED', details: { field: 'downloadAssetId' } });
    expect((await patch(id, { downloadAssetId: assetId, downloadUrl: null })).statusCode).toBe(200);
  });

  it.each([null, ''])('description %j clears the description (#3601); clearing again, or leaving it out, changes nothing', async (empty) => {
    const existing = body();
    const id = await created(existing);
    const entries = () =>
      sql(`select state_before, state_after from audit_log_entries where action = 'product.update' and object_id = ?`, [id]);
    expect((await patch(id, { visibility: 'public' })).statusCode).toBe(200);
    expect((await row(id))['description']).toBe('Old text');
    expect((await patch(id, { description: empty })).statusCode).toBe(200);
    expect((await row(id))['description']).toBeNull();
    expect((await patch(id, { description: empty })).statusCode).toBe(200);
    expect((await put(existing.sku, { ...existing, description: empty })).statusCode).toBe(200);
    expect(await entries()).toEqual([
      {
        state_before: expect.objectContaining({ description: 'Old text' }),
        state_after: expect.objectContaining({ description: null, changedFields: ['description'] }),
      },
    ]);
    await port.update(id, { description: 'New text' });
    await port.update(id, { description: empty });
    expect((await row(id))['description']).toBeNull();
  });

  it('an upsert without a description keeps the text of a known product and creates a new one without', async () => {
    const existing = body();
    const id = await created(existing);
    const { description: _left, ...without } = existing;
    const known = await put(existing.sku, { ...without, name: 'After' });
    expect(known.statusCode, known.body).toBe(200);
    expect(await row(id)).toMatchObject({ name: 'After', description: 'Old text' });

    const fresh = { ...without, sku: `F3600-${randomUUID().slice(0, 12)}` };
    const first = await put(fresh.sku, fresh);
    expect(first.statusCode, first.body).toBe(201);
    expect((await row(first.json<{ data: { id: string } }>().data.id))['description']).toBeNull();
    // The admin create still asks for the field.
    expect((await post({ ...fresh, sku: `${fresh.sku}-A` })).statusCode).toBe(400);
  });

  it('an upsert that names no download keeps the stored one; null for it, or a new virtual product without one, is refused', async () => {
    const existing = body('virtual');
    const id = await created(existing);
    const { downloadUrl: _left, ...without } = existing as typeof existing & { downloadUrl: string };
    const known = await put(existing.sku, { ...without, name: 'After' });
    expect(known.statusCode, known.body).toBe(200);
    expect(await row(id)).toMatchObject({ name: 'After', download_url: OLD_URL });

    const fresh = { ...without, sku: `F3600-${randomUUID().slice(0, 12)}` };
    const refused = [
      await put(fresh.sku, fresh),
      await put(existing.sku, { ...without, downloadUrl: null, downloadAssetId: null }),
      await put(existing.sku, { ...without, downloadUrl: null }),
      await post(fresh),
    ];
    // The same answer everywhere, the admin create's included.
    const answers = refused.map((res) => {
      const { code, message, details } = errorOf(res);
      return { status: res.statusCode, code, message, details };
    });
    expect(answers[0]).toMatchObject({ status: 400, code: 'VALIDATION_FAILED' });
    for (const answer of answers) expect(answer).toEqual(answers[0]);
    expect((await row(id))['download_url']).toBe(OLD_URL);
    expect(await sql('select 1 from products where sku = ?', [fresh.sku])).toEqual([]);
  });

  it('a create and an update refuse the same bad fulfilment values', async () => {
    const existing = body();
    const id = await created(existing);
    for (const bad of [
      { fulfilmentStrategy: 'nearest' },
      { fulfilmentStrategyWarehouseOrder: ['not-a-uuid'] },
      { fulfilmentStrategyWarehouseOrder: WAREHOUSE },
    ]) {
      const fresh = body('simple', bad);
      const codes = [await post(fresh), await patch(id, bad), await put(fresh.sku, fresh), await put(existing.sku, { ...existing, ...bad })].map(
        (res) => [res.statusCode, errorOf(res).code],
      );
      expect(codes).toEqual(Array.from({ length: 4 }, () => [400, 'VALIDATION_FAILED']));
    }
  });

  it('refuses an address on a simple product, none on a virtual one, and a file that is not there', async () => {
    const simple = await created(body());
    const virtual = await created(body('virtual'));
    for (const res of [await patch(simple, { downloadUrl: NEW_URL }), await patch(virtual, { downloadUrl: null })]) {
      expect(res.statusCode, res.body).toBe(422);
      expect(errorOf(res)).toMatchObject({ code: 'VALIDATION_FAILED', details: { field: 'downloadUrl' } });
    }
    const missing = await patch(virtual, { downloadAssetId: randomUUID(), downloadUrl: null });
    expect(missing.statusCode, missing.body).toBe(404);
    expect(errorOf(missing).code).toBe('ASSET_NOT_FOUND');
    expect((await row(virtual))['download_url']).toBe(OLD_URL);
  });

  it('a row that already breaks the download rule takes an update that names neither field', async () => {
    const noDownload = await created(body('virtual'));
    const simpleBody = body();
    const withAddress = await created(simpleBody);
    await sql('update products set download_url = null where id = ?', [noDownload]);
    await sql('update products set download_url = ? where id = ?', [OLD_URL, withAddress]);
    for (const id of [noDownload, withAddress]) {
      const res = await patch(id, { status: 'active', backorderEnabled: true });
      expect(res.statusCode, res.body).toBe(200);
      expect(await row(id)).toMatchObject({ status: 'active', backorder_enabled: true });
    }
    expect((await put(simpleBody.sku, { ...simpleBody, name: 'After' })).statusCode).toBe(200);
    expect((await patch(withAddress, { downloadUrl: null })).statusCode).toBe(200);
    expect((await row(withAddress))['download_url']).toBeNull();
  });
});
