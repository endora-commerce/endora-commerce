import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { UpdateProductRequest, UpdateVariantRequest } from '@endora-commerce/contracts';
import { AuditLogEntry } from '@endora-commerce/platform/kernel';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { makeColorAnAxis } from '../../helpers/variant-axis.js';

/**
 * `product.update` and `product_variant.update` — the entry shows every field the write can change,
 * with its value before and after.
 *
 * One write per member of the admin `PATCH`, each on its own, so no field can change without the
 * entry showing it. `satisfies` holds the lists to the contracts: a new member fails the type-check
 * here until it is given a case.
 */
const cookies = { b2b_session: 'stub-admin-session' };
const WAREHOUSE = '00000000-0000-4000-8000-0000000d0001';
const STORED_URL = 'https://files.example.com/old.pdf';
const FROM = '2027-01-01T00:00:00.000Z';
const UNTIL = '2027-02-01T00:00:00.000Z';

/** What a case may need that only the database knows. */
interface Seeded {
  readonly categoryId: string;
  readonly attributeSetId: string;
  readonly organizationId: string;
  readonly assetId: string;
}
type Write<T> = (seeded: Seeded) => { readonly patch: T; readonly before: Record<string, unknown> };

const PRODUCT_WRITES = {
  sku: () => ({ patch: { sku: 'AUDIT-RENAMED' }, before: { sku: 'AUDIT-sku' } }),
  name: () => ({ patch: { name: 'Renamed' }, before: { name: 'Before' } }),
  description: () => ({ patch: { description: 'New text' }, before: { description: 'Old text' } }),
  categoryIds: ({ categoryId }) => ({ patch: { categoryIds: [categoryId] }, before: { categoryIds: [] } }),
  attributeValues: () => ({ patch: { attributeValues: { color: 'red' } }, before: { attributeValues: {} } }),
  stockMode: () => ({ patch: { stockMode: 'numeric' }, before: { stockMode: null } }),
  visibility: () => ({ patch: { visibility: 'logged_in_only' }, before: { visibility: 'public' } }),
  status: () => ({ patch: { status: 'active' }, before: { status: 'inactive' } }),
  allowedOrganizationIds: ({ organizationId }) => ({ patch: { allowedOrganizationIds: [organizationId] }, before: { allowedOrganizationIds: [] } }),
  attributeSetId: ({ attributeSetId }) => ({ patch: { attributeSetId }, before: { attributeSetId: expect.not.stringMatching(attributeSetId) } }),
  manageStock: () => ({ patch: { manageStock: false }, before: { manageStock: true } }),
  backorderEnabled: () => ({ patch: { backorderEnabled: true }, before: { backorderEnabled: false } }),
  lowStockThreshold: () => ({ patch: { lowStockThreshold: 4 }, before: { lowStockThreshold: null } }),
  lowStockThresholdMode: () => ({ patch: { lowStockThresholdMode: 'per_warehouse' }, before: { lowStockThresholdMode: 'cumulative' } }),
  fulfilmentStrategy: () => ({ patch: { fulfilmentStrategy: 'default_first' }, before: { fulfilmentStrategy: null } }),
  fulfilmentStrategyWarehouseOrder: () => ({ patch: { fulfilmentStrategyWarehouseOrder: [WAREHOUSE] }, before: { fulfilmentStrategyWarehouseOrder: null } }),
  minOrderQuantity: () => ({ patch: { minOrderQuantity: 3 }, before: { minOrderQuantity: null } }),
  returnable: () => ({ patch: { returnable: true }, before: { returnable: false } }),
  publishFrom: () => ({ patch: { publishFrom: FROM }, before: { publishFrom: null } }),
  publishUntil: () => ({ patch: { publishUntil: UNTIL }, before: { publishUntil: null } }),
  downloadAssetId: ({ assetId }) => ({
    patch: { downloadAssetId: assetId, downloadUrl: null },
    before: { downloadAssetId: null, downloadUrl: STORED_URL },
  }),
  downloadUrl: () => ({ patch: { downloadUrl: 'https://files.example.com/new.pdf' }, before: { downloadUrl: STORED_URL } }),
  // Accepted when it is the stored type, refused otherwise (#3600).
  type: null,
  // The values of a hooked module, which that module records; and the version the caller read.
  extensions: null,
  version: null,
} satisfies Record<keyof UpdateProductRequest, Write<UpdateProductRequest> | null>;

const VARIANT_WRITES = {
  variantAttributeValues: () => ({ patch: { variantAttributeValues: { color: 'red' } }, before: { variantAttributeValues: {} } }),
  stockLevel: () => ({ patch: { stockLevel: 7 }, before: { stockLevel: 0 } }),
} satisfies Record<keyof UpdateVariantRequest, Write<UpdateVariantRequest>>;

describe('the audit entry of a product or variant update shows the field it wrote', () => {
  let h: BackendServerHandle;
  let seeded: Seeded;

  beforeAll(async () => {
    h = await setupBackendServer();
    await makeColorAnAxis(h.em());
    const db = h.em().getConnection();
    const [category] = await db.execute<Array<{ id: string }>>(`select id from categories where deleted_at is null limit 1`);
    const [organization] = await db.execute<Array<{ id: string }>>(`select id from organizations limit 1`);
    const [set] = await db.execute<Array<{ id: string }>>(
      `insert into attribute_sets (id, code, name, created_at, updated_at) values (gen_random_uuid(), 'audit', '{"en":"Audit"}', now(), now()) returning id`,
    );
    const assetId = randomUUID();
    await db.execute(
      `insert into "assets" ("id", "kind", "filename", "mime_type", "size_bytes", "storage_url", "visibility",
         "storage_backend", "storage_locator", "created_at", "updated_at")
       values (?, 'pdf', 'audit.pdf', 'application/pdf', 1, ?, 'public', 'local', ?, now(), now())`,
      [assetId, `audit/${assetId}`, `audit/${assetId}`],
    );
    seeded = { categoryId: category!.id, organizationId: organization!.id, attributeSetId: set!.id, assetId };
  });
  afterAll(async () => {
    await teardownBackendServer(h);
  });

  async function send(method: 'POST' | 'PATCH', path: string, payload: object): Promise<string> {
    const res = await h.app.inject({ method, url: `/api/v1/admin/catalog/products${path}`, payload, cookies });
    expect(res.statusCode, res.body).toBeLessThan(300);
    return res.json<{ data: { id: string } }>().data.id;
  }
  const product = (sku: string, type: 'simple' | 'configurable' | 'virtual') =>
    send('POST', '', { sku, type, ...(type === 'virtual' ? { downloadUrl: STORED_URL } : {}), name: 'Before', description: 'Old text', categoryIds: [], attributeValues: {}, visibility: 'public' });

  async function expectShown(action: string, objectId: string, { patch, before }: ReturnType<Write<object>>): Promise<void> {
    const entries = await h.em().find(AuditLogEntry, { action, objectId });
    expect(entries).toHaveLength(1);
    expect(entries[0]!.stateBefore).toMatchObject(before);
    expect(entries[0]!.stateAfter).toMatchObject(patch);
    // Both states hold the same fields, so a reader can compare them key by key.
    const { changedFields: _names, ...after } = entries[0]!.stateAfter as Record<string, unknown>;
    expect(Object.keys(after).sort()).toEqual(Object.keys(entries[0]!.stateBefore as object).sort());
  }

  it.each(Object.entries(PRODUCT_WRITES).flatMap(([field, write]) => (write ? [{ field, write: write as Write<UpdateProductRequest> }] : [])))(
    'product.update — $field',
    async ({ field, write }) => {
      const id = await product(`AUDIT-${field}`, field.startsWith('download') ? 'virtual' : 'simple');
      const one = write(seeded);
      await send('PATCH', `/${id}`, one.patch);
      await expectShown('product.update', id, one);
    },
  );

  it.each(Object.entries(VARIANT_WRITES).map(([field, write]) => ({ field, write: write as Write<UpdateVariantRequest> })))(
    'product_variant.update — $field',
    async ({ field, write }) => {
      const parent = await product(`AUDIT-V-${field}`, 'configurable');
      const id = await send('POST', `/${parent}/variants`, { sku: `AUDIT-V-${field}-1`, variantAttributeValues: {}, stockLevel: 0 });
      const one = write(seeded);
      await send('PATCH', `/${parent}/variants/${id}`, one.patch);
      await expectShown('product_variant.update', id, one);
    },
  );

  it('an update that changes nothing shows nothing as changed', async () => {
    const id = await product('AUDIT-SAME', 'configurable');
    const variant = await send('POST', `/${id}/variants`, { sku: 'AUDIT-SAME-1', variantAttributeValues: { color: 'red' }, stockLevel: 2 });
    await send('PATCH', `/${id}`, { name: 'Before', visibility: 'public', categoryIds: [] });
    await send('PATCH', `/${id}/variants/${variant}`, { variantAttributeValues: { color: 'red' }, stockLevel: 2 });
    const entries = await h.em().find(AuditLogEntry, { action: { $in: ['product.update', 'product_variant.update'] }, objectId: { $in: [id, variant] } });
    expect(entries.map((e) => ({ action: e.action, before: e.stateBefore, after: e.stateAfter }))).toEqual([]);
  });
});
