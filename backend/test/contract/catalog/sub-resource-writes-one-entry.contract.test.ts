import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AuditLogEntry } from '@endora-commerce/platform/kernel';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { TEST_ADMIN_ID } from '../../helpers/test-actors.js';

/**
 * Issue #2474 — the catalog's admin sub-resource writes (attachment types, gallery items,
 * packaging units, product links, grouped items, bundle slots and their options) each run
 * as a Command in their service, and the Command's entry is the request's only audit-log
 * entry. The route no longer writes a second row of its own beside it: not under the same
 * action, and not under the route's older names (`gallery.create`, `product_link.create`
 * per link, `grouped_item.create`, `bundle_slot_option.create` / `.delete`).
 *
 * The entry names the administrator and carries the request's IP address and user agent
 * (`specs/conventions/audit-state.md` §7).
 *
 * A bulk edit's summary entry (`product.bulk_update` about the run) is written once per
 * inline run, with the same columns.
 */
const ADMIN = { b2b_session: 'stub-admin-session' };
const USER_AGENT = 'catalog-sub-resource-entries-test';
const RUN = randomUUID().slice(0, 8);

interface Entry {
  action: string;
  objectType: string;
  objectId: string;
  actorAdminUserId: string | null;
  ipAddress: string | null;
  userAgent: string | null;
}

describe('catalog sub-resource writes record one audit-log entry each (#2474)', () => {
  let h: BackendServerHandle;

  beforeAll(async () => {
    h = await setupBackendServer();
  }, 60_000);

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  /** One request, under its own request id, and every entry written under that id. */
  async function call(
    method: 'POST' | 'PATCH' | 'PUT' | 'DELETE',
    url: string,
    payload?: unknown,
  ): Promise<{ status: number; body: string; json: () => unknown; entries: Entry[] }> {
    const requestId = `cat2474-${randomUUID()}`;
    const res = await h.app.inject({
      method,
      url,
      cookies: ADMIN,
      headers: { 'user-agent': USER_AGENT, 'x-request-id': requestId },
      ...(payload === undefined ? {} : { payload: payload as Record<string, unknown> }),
    });
    const rows = await h.em().fork().find(AuditLogEntry, { requestId }, { orderBy: { actedAt: 'asc' } });
    const entries = rows.map((row) => ({
      action: row.action,
      objectType: row.objectType,
      objectId: row.objectId,
      actorAdminUserId: row.actorAdminUserId ?? null,
      ipAddress: row.ipAddress ?? null,
      userAgent: row.userAgent ?? null,
    }));
    return { status: res.statusCode, body: res.body, json: () => res.json(), entries };
  }

  /** Exactly one entry, the Command's, naming the administrator with the request's network columns. */
  function expectOne(entries: Entry[], action: string, objectType: string, objectId: string): void {
    expect(entries.map((e) => [e.action, e.objectType, e.objectId])).toEqual([[action, objectType, objectId]]);
    const [entry] = entries;
    expect(entry!.actorAdminUserId).toBe(TEST_ADMIN_ID);
    expect(entry!.ipAddress).toBeTruthy();
    expect(entry!.userAgent).toBe(USER_AGENT);
  }

  async function product(suffix: string, type: 'simple' | 'grouped' | 'bundle' = 'simple'): Promise<string> {
    const res = await call('POST', '/api/v1/admin/catalog/products', {
      sku: `CAT2474-${RUN}-${suffix}`,
      type,
      name: `Issue 2474 ${suffix}`,
      description: '',
      categoryIds: [],
      attributeValues: {},
      visibility: 'public',
    });
    expect(res.status, res.body).toBe(201);
    return (res.json() as { data: { id: string } }).data.id;
  }

  const idOf = (res: { json: () => unknown }): string => (res.json() as { data: { id: string } }).data.id;

  it('attachment types: create, update and delete', async () => {
    const created = await call('POST', '/api/v1/admin/catalog/attachment-types', {
      code: `t2474_${RUN}`,
      name: { 'en-US': 'Issue 2474' },
    });
    expect(created.status, created.body).toBe(201);
    const id = idOf(created);
    expectOne(created.entries, 'attachment_type.create', 'attachment_type', id);

    const updated = await call('PATCH', `/api/v1/admin/catalog/attachment-types/${id}`, { position: 3 });
    expect(updated.status, updated.body).toBe(200);
    expectOne(updated.entries, 'attachment_type.update', 'attachment_type', id);

    const deleted = await call('DELETE', `/api/v1/admin/catalog/attachment-types/${id}`);
    expect(deleted.status, deleted.body).toBe(204);
    expectOne(deleted.entries, 'attachment_type.delete', 'attachment_type', id);
  });

  it('gallery: adding an item records gallery_item.create only', async () => {
    const productId = await product('gallery');
    const assetId = randomUUID();
    await h.orm.em.getConnection().execute(
      `insert into assets (id, kind, filename, mime_type, size_bytes, storage_url, created_at, updated_at)
       values (?, 'image', 'test.png', 'image/png', 1024, 'https://example.test/asset.png', now(), now())`,
      [assetId],
    );
    const created = await call('POST', `/api/v1/admin/catalog/products/${productId}/gallery`, { assetId });
    expect(created.status, created.body).toBe(201);
    expectOne(created.entries, 'gallery_item.create', 'gallery_item', idOf(created));
  });

  it('packaging units: delete and reorder', async () => {
    const productId = await product('packaging');
    const base = `/api/v1/admin/catalog/products/${productId}/packaging-units`;
    const a = await call('POST', base, { name: `Box ${RUN}`, baseQuantity: 6 });
    const b = await call('POST', base, { name: `Pallet ${RUN}`, baseQuantity: 240 });
    expect([a.status, b.status]).toEqual([201, 201]);

    const reordered = await call('PATCH', `${base}/reorder`, { orderedIds: [idOf(b), idOf(a)] });
    expect(reordered.status, reordered.body).toBe(200);
    expectOne(reordered.entries, 'packaging_unit.reorder', 'packaging_unit', productId);

    const deleted = await call('DELETE', `${base}/${idOf(a)}`);
    expect(deleted.status, deleted.body).toBe(204);
    expectOne(deleted.entries, 'packaging_unit.delete', 'packaging_unit', idOf(a));
  });

  it('product links: one entry for a request creating two links, and one for a delete and a reorder', async () => {
    const source = await product('link-source');
    const first = await product('link-target-1');
    const second = await product('link-target-2');
    const base = `/api/v1/admin/catalog/products/${source}/links`;

    const created = await call('POST', base, {
      links: [
        { targetProductId: first, kind: 'related' },
        { targetProductId: second, kind: 'related' },
      ],
    });
    expect(created.status, created.body).toBe(201);
    expectOne(created.entries, 'product_link.bulk_create', 'product_link', source);
    const linkIds = (created.json() as { data: Array<{ id: string }> }).data.map((l) => l.id);

    const reordered = await call('PUT', `${base}/related/order`, { linkIds: [...linkIds].reverse() });
    expect(reordered.status, reordered.body).toBe(200);
    expectOne(reordered.entries, 'product_link.reorder', 'product_link', source);

    const deleted = await call('DELETE', `${base}/${linkIds[0]}`);
    expect(deleted.status, deleted.body).toBe(204);
    expectOne(deleted.entries, 'product_link.delete', 'product_link', linkIds[0]!);
  });

  it('grouped items: add, update and delete', async () => {
    const parent = await product('grouped', 'grouped');
    const child = await product('grouped-child');
    const base = `/api/v1/admin/catalog/products/${parent}/grouped-items`;

    const created = await call('POST', base, { childProductId: child, quantity: 2 });
    expect(created.status, created.body).toBe(201);
    const id = idOf(created);
    expectOne(created.entries, 'grouped_item.add', 'grouped_item', id);

    const updated = await call('PATCH', `${base}/${id}`, { quantity: 4 });
    expect(updated.status, updated.body).toBe(200);
    expectOne(updated.entries, 'grouped_item.update', 'grouped_item', id);

    const deleted = await call('DELETE', `${base}/${id}`);
    expect(deleted.status, deleted.body).toBe(204);
    expectOne(deleted.entries, 'grouped_item.delete', 'grouped_item', id);
  });

  it('bundle slots and options: slot create, update and delete; option add and remove', async () => {
    const parent = await product('bundle', 'bundle');
    const option = await product('bundle-option');
    const base = `/api/v1/admin/catalog/products/${parent}/bundle-slots`;

    const slot = await call('POST', base, { name: { 'en-US': 'Colour' }, maxQuantity: 2 });
    expect(slot.status, slot.body).toBe(201);
    const slotId = idOf(slot);
    expectOne(slot.entries, 'bundle_slot.create', 'bundle_slot', slotId);

    const updated = await call('PATCH', `${base}/${slotId}`, { maxQuantity: 3 });
    expect(updated.status, updated.body).toBe(200);
    expectOne(updated.entries, 'bundle_slot.update', 'bundle_slot', slotId);

    const added = await call('POST', `${base}/${slotId}/options`, { optionProductId: option });
    expect(added.status, added.body).toBe(201);
    const optionId = idOf(added);
    expectOne(added.entries, 'bundle_option.add', 'bundle_slot', optionId);

    const removed = await call('DELETE', `${base}/${slotId}/options/${optionId}`);
    expect(removed.status, removed.body).toBe(204);
    expectOne(removed.entries, 'bundle_option.remove', 'bundle_slot', optionId);

    const deleted = await call('DELETE', `${base}/${slotId}`);
    expect(deleted.status, deleted.body).toBe(204);
    expectOne(deleted.entries, 'bundle_slot.delete', 'bundle_slot', slotId);
  });

  it('an inline bulk edit records one product.bulk_update summary beside one item entry per product', async () => {
    const ids = [await product('bulk-1'), await product('bulk-2')];
    const res = await call('POST', '/api/v1/admin/catalog/products/bulk-update', {
      productIds: ids,
      fields: { visibility: 'logged_in_only' },
    });
    expect(res.status, res.body).toBe(200);
    const { bulkOperationId } = (res.json() as { data: { bulkOperationId: string } }).data;
    const summary = res.entries.filter((e) => e.action === 'product.bulk_update');
    expectOne(summary, 'product.bulk_update', 'bulk_operation', bulkOperationId);
    expect(res.entries.filter((e) => e.action === 'product.bulk_update.item').map((e) => e.objectId).sort()).toEqual(
      [...ids].sort(),
    );
    expect(res.entries).toHaveLength(3);
  });
});
