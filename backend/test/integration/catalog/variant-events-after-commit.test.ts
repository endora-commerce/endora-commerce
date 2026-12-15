import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { CatalogProductCommandPort } from '@endora-commerce/contracts';
import { withSystemScopeActingFor } from '@endora-commerce/platform/tenancy';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { TEST_ADMIN_ID } from '../../helpers/test-actors.js';

/**
 * Issue #1987 — a variant create, update or delete announces `product.updated.v1`
 * `['variants']` as its Command's own event: buffered, dispatched after the commit and
 * awaited before the write answers, and never announced for a write that rolled back.
 * The admin routes and `catalogProductCommandPort` run the same method; both are covered.
 *
 * The subscriber first waits, then reads the product's variant rows on a connection of
 * its own. Each assertion runs the moment the write answers, with no polling: the
 * subscriber has already finished (the dispatch was awaited), and what it read is the
 * committed state.
 */

const ADMIN = { b2b_session: 'stub-admin-session' };
const PRODUCTS = '/api/v1/admin/catalog/products';

type VariantRow = { sku: string; stock_level: number | null };

interface Seen {
  changedFields: unknown;
  payloadKeys: string[];
  /** The product's variant rows as the subscriber read them after the dispatch. */
  variants: VariantRow[];
}

describe('variant writes announce product.updated.v1 after commit (#1987) [real DB]', () => {
  let h: BackendServerHandle;
  let port: CatalogProductCommandPort;
  /** Announcements per product this file created; other products are ignored. */
  const seen = new Map<string, Seen[]>();
  let off: (() => void) | undefined;

  const asAdmin = <T>(fn: () => Promise<T>): Promise<T> =>
    withSystemScopeActingFor(TEST_ADMIN_ID, 'test: variant events after commit', fn);

  const seenFor = (productId: string): Seen[] => seen.get(productId) ?? [];

  async function configurable(): Promise<string> {
    const res = await h.app.inject({
      method: 'POST',
      url: PRODUCTS,
      cookies: ADMIN,
      payload: {
        sku: `VEV-${randomUUID().slice(0, 8)}`,
        type: 'configurable',
        name: 'Variant events parent',
        description: '',
        categoryIds: [],
        attributeValues: {},
        visibility: 'public',
      },
    });
    expect(res.statusCode, res.body).toBe(201);
    const id = (res.json() as { data: { id: string } }).data.id;
    seen.set(id, []);
    return id;
  }

  beforeAll(async () => {
    h = await setupBackendServer();
    port = h.container.resolve<CatalogProductCommandPort>('catalogProductCommandPort');
    off = h.eventBus.on('product.updated.v1', async (payload) => {
      const p = payload as unknown as Record<string, unknown>;
      const mine = seen.get(String(p['productId']));
      if (!mine) return;
      // Long enough that an announcement nobody awaits is still pending when the write answers.
      await new Promise((resolve) => setTimeout(resolve, 250));
      const variants = (await h
        .em()
        .fork()
        .getConnection()
        .execute('select sku, stock_level from product_variants where parent_product_id = ? order by sku', [
          p['productId'],
        ])) as VariantRow[];
      mine.push({ changedFields: p['changedFields'], payloadKeys: Object.keys(p).sort(), variants });
    });
  });

  afterAll(async () => {
    off?.();
    if (h) await teardownBackendServer(h);
  });

  /** The product has exactly `count` announcements, the last of which saw `variants`. */
  function expectAnnounced(productId: string, count: number, variants: VariantRow[]): void {
    const mine = seenFor(productId);
    expect(mine).toHaveLength(count);
    const last = mine[count - 1]!;
    expect(last.payloadKeys).toEqual(['changedFields', 'eventId', 'occurredAt', 'productId']);
    expect(last.changedFields).toEqual(['variants']);
    expect(last.variants).toEqual(variants);
  }

  it('route: create, update and delete each announce once, after the commit, before answering', async () => {
    const productId = await configurable();
    const sku = `VEV-RED-${randomUUID().slice(0, 8)}`;

    const created = await h.app.inject({
      method: 'POST',
      url: `${PRODUCTS}/${productId}/variants`,
      cookies: ADMIN,
      payload: { sku, variantAttributeValues: { color: 'red' }, stockLevel: 4 },
    });
    expect(created.statusCode, created.body).toBe(201);
    expectAnnounced(productId, 1, [{ sku, stock_level: 4 }]);
    const variantId = (created.json() as { data: { id: string } }).data.id;

    const updated = await h.app.inject({
      method: 'PATCH',
      url: `${PRODUCTS}/${productId}/variants/${variantId}`,
      cookies: ADMIN,
      payload: { stockLevel: 9 },
    });
    expect(updated.statusCode, updated.body).toBe(200);
    expectAnnounced(productId, 2, [{ sku, stock_level: 9 }]);

    const deleted = await h.app.inject({
      method: 'DELETE',
      url: `${PRODUCTS}/${productId}/variants/${variantId}`,
      cookies: ADMIN,
    });
    expect(deleted.statusCode, deleted.body).toBe(204);
    expectAnnounced(productId, 3, []);
  });

  it('port: create, update and delete each announce once, after the commit, before answering', async () => {
    const productId = await configurable();
    const sku = `VEV-BLUE-${randomUUID().slice(0, 8)}`;

    const record = await asAdmin(() =>
      port.createVariant(productId, { sku, variantAttributeValues: { color: 'blue' }, stockLevel: 1 }),
    );
    expectAnnounced(productId, 1, [{ sku, stock_level: 1 }]);

    await asAdmin(() => port.updateVariant(productId, record.id, { stockLevel: 2 }));
    expectAnnounced(productId, 2, [{ sku, stock_level: 2 }]);

    await asAdmin(() => port.deleteVariant(productId, record.id));
    expectAnnounced(productId, 3, []);
  });

  it('a create that rolls back announces nothing', async () => {
    const productId = await configurable();
    const sku = `VEV-DUP-${randomUUID().slice(0, 8)}`;
    const first = await h.app.inject({
      method: 'POST',
      url: `${PRODUCTS}/${productId}/variants`,
      cookies: ADMIN,
      payload: { sku, variantAttributeValues: {} },
    });
    expect(first.statusCode, first.body).toBe(201);
    expectAnnounced(productId, 1, [{ sku, stock_level: null }]);

    // The same SKU again: the insert fails on the unique index and the Command rolls back.
    const second = await h.app.inject({
      method: 'POST',
      url: `${PRODUCTS}/${productId}/variants`,
      cookies: ADMIN,
      payload: { sku, variantAttributeValues: {} },
    });
    expect(second.statusCode, second.body).toBe(409);
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(seenFor(productId)).toHaveLength(1);
  });

  it('an update or a delete that rolls back announces nothing', async () => {
    const productId = await configurable();
    const missing = randomUUID();
    const update = await h.app.inject({
      method: 'PATCH',
      url: `${PRODUCTS}/${productId}/variants/${missing}`,
      cookies: ADMIN,
      payload: { stockLevel: 1 },
    });
    expect(update.statusCode, update.body).toBe(404);
    const remove = await h.app.inject({
      method: 'DELETE',
      url: `${PRODUCTS}/${productId}/variants/${missing}`,
      cookies: ADMIN,
    });
    expect(remove.statusCode, remove.body).toBe(404);
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(seenFor(productId)).toHaveLength(0);
  });
});
