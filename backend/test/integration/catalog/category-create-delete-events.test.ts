import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { CatalogCategoryCommandPort, CatalogCategoryReadPort } from '@endora-commerce/contracts';
import { withSystemScopeActingFor } from '@endora-commerce/platform/tenancy';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { TEST_ADMIN_ID } from '../../helpers/test-actors.js';

/**
 * Issues #1970 and #1971 — what a category create and a category delete do
 * beside their own row.
 *
 * #1970: the bind of a new category to the default sales channel runs inside
 * the create's transaction. A create that fails after the bind leaves no
 * category, no membership row and no membership audit entry, so a retry with
 * the same slug succeeds instead of answering `409 CATEGORY_SLUG_TAKEN` for a
 * category that sits in no channel. Both the admin route and
 * `catalogCategoryCommandPort.create` run the same Command.
 *
 * #1971: the create emits `category.created.v1` and the delete
 * `category.deleted.v1`. Both flush the storefront's `catalog:categories`
 * cache, and the delete re-indexes the products of the deleted category
 * through search's subtree re-index — whose projection no longer carries a
 * deleted category's slug.
 */

const ADMIN = { b2b_session: 'stub-admin-session' };
const CATEGORIES = '/api/v1/admin/catalog/categories';

type BindArgs = [entityType: string, entityId: string, options?: { em?: unknown }];
type Bind = (...args: BindArgs) => Promise<unknown>;

describe('category create and delete — channel bind, events, re-index (#1970, #1971)', () => {
  let h: BackendServerHandle;
  let port: CatalogCategoryCommandPort;
  let read: CatalogCategoryReadPort;
  const stamp = randomUUID().replace(/-/g, '').slice(0, 8);
  let seq = 0;
  const slug = (): string => `ccd-${stamp}-${seq++}`;

  const created: string[] = [];
  const deleted: string[] = [];
  const revalidated: string[][] = [];
  const reindexed: string[] = [];
  const restores: Array<() => void> = [];

  const asAdmin = <T>(fn: () => Promise<T>): Promise<T> =>
    withSystemScopeActingFor(TEST_ADMIN_ID, 'test: category create and delete', fn);

  const cradle = (): Record<string, unknown> => h.container.cradle as unknown as Record<string, unknown>;

  async function count(sql: string, params: unknown[]): Promise<number> {
    const rows = await h.em().fork().getConnection().execute<Array<{ n: string }>>(sql, params);
    return Number(rows[0]!.n);
  }

  const categoriesWithSlug = (s: string) => count('select count(*)::text as n from "categories" where "slug" = ?', [s]);
  const channelRows = (id: string) =>
    count('select count(*)::text as n from "sales_channel_categories" where "category_id" = ?', [id]);
  const membershipEntries = (id: string) =>
    count(
      `select count(*)::text as n from "audit_log_entries"
        where "object_type" = 'sales_channel_membership' and "object_id" like ?`,
      [`%:category:${id}`],
    );
  const createEntries = (id: string) =>
    count(
      `select count(*)::text as n from "audit_log_entries" where "object_type" = 'category' and "object_id" = ?`,
      [id],
    );

  /**
   * Makes the next default-channel bind of a category succeed and then throw —
   * a failure *after* the bind, the case where a post-commit bind left the
   * category behind. Answers the id the bind was asked for.
   */
  function failAfterNextBind(): { boundId: () => string | undefined } {
    const membership = cradle()['salesChannelMembershipPort'] as { bindToDefaultIfEmpty: Bind };
    const original = membership.bindToDefaultIfEmpty;
    let boundId: string | undefined;
    const restore = (): void => {
      membership.bindToDefaultIfEmpty = original;
    };
    membership.bindToDefaultIfEmpty = async (...args: BindArgs) => {
      if (args[0] !== 'category') return original.apply(membership, args);
      restore();
      boundId = args[1];
      await original.apply(membership, args);
      throw new Error('test: failure after the default-channel bind');
    };
    restores.push(restore);
    return { boundId: () => boundId };
  }

  beforeAll(async () => {
    h = await setupBackendServer();
    port = h.container.resolve<CatalogCategoryCommandPort>('catalogCategoryCommandPort');
    read = h.container.resolve<CatalogCategoryReadPort>('catalogCategoryReadPort');

    const offCreated = h.eventBus.on('category.created.v1' as never, (payload: unknown) => {
      created.push((payload as { categoryId: string }).categoryId);
    });
    const offDeleted = h.eventBus.on('category.deleted.v1' as never, (payload: unknown) => {
      deleted.push((payload as { categoryId: string }).categoryId);
    });
    restores.push(offCreated, offDeleted);

    // The storefront call is replaced by a recorder: nothing reaches a storefront.
    const revalidator = cradle()['catalogCategoryRevalidator'] as { revalidate: (tags: string[]) => Promise<void> };
    const originalRevalidate = revalidator.revalidate;
    revalidator.revalidate = async (tags: string[]) => {
      revalidated.push([...tags]);
    };
    restores.push(() => {
      revalidator.revalidate = originalRevalidate;
    });

    // Search marks the deleted category's subtree for the queued index sync
    // (spec 202, R-22) instead of re-indexing inline. The subtree read is
    // recorded and still answered by the real indexer: no Meilisearch write here.
    const indexer = h.search.indexer as unknown as { categorySubtreeProductIds: (id: string) => Promise<string[]> };
    const originalSubtree = indexer.categorySubtreeProductIds.bind(indexer);
    indexer.categorySubtreeProductIds = async (id: string) => {
      reindexed.push(id);
      return originalSubtree(id);
    };
    restores.push(() => {
      indexer.categorySubtreeProductIds = originalSubtree;
    });
  });

  afterAll(async () => {
    for (const restore of restores.reverse()) restore();
    await teardownBackendServer(h);
  });

  describe('#1970 — the default-channel bind is part of the create', () => {
    it('admin route: a create that fails after the bind leaves no category, no membership and no entry; a retry succeeds', async () => {
      const s = slug();
      const probe = failAfterNextBind();
      const res = await h.app.inject({
        method: 'POST',
        url: CATEGORIES,
        cookies: ADMIN,
        payload: { name: { en: `Bind ${s}` }, slug: s },
      });
      expect(res.statusCode, res.body).toBe(500);

      const id = probe.boundId();
      expect(id).toBeDefined();
      expect(await categoriesWithSlug(s)).toBe(0);
      expect(await channelRows(id!)).toBe(0);
      expect(await membershipEntries(id!)).toBe(0);
      expect(await createEntries(id!)).toBe(0);

      const retry = await h.app.inject({
        method: 'POST',
        url: CATEGORIES,
        cookies: ADMIN,
        payload: { name: { en: `Bind ${s}` }, slug: s },
      });
      expect(retry.statusCode, retry.body).toBe(201);
      const retried = (retry.json() as { data: { id: string } }).data.id;
      expect(await channelRows(retried)).toBe(1);
      expect(await membershipEntries(retried)).toBe(1);
    });

    it('catalogCategoryCommandPort.create: the same, through the port', async () => {
      const s = slug();
      const probe = failAfterNextBind();
      await expect(asAdmin(() => port.create({ name: { en: `Port bind ${s}` }, slug: s }))).rejects.toThrow(
        'failure after the default-channel bind',
      );

      const id = probe.boundId();
      expect(id).toBeDefined();
      expect(await categoriesWithSlug(s)).toBe(0);
      expect(await channelRows(id!)).toBe(0);
      expect(await membershipEntries(id!)).toBe(0);
      expect(await createEntries(id!)).toBe(0);

      const retried = await asAdmin(() => port.create({ name: { en: `Port bind ${s}` }, slug: s }));
      expect(await channelRows(retried.id)).toBe(1);
    });
  });

  describe('#1971 — category.created.v1 and category.deleted.v1', () => {
    it('a create announces category.created.v1 and flushes the navigation cache', async () => {
      const flushesBefore = revalidated.length;
      const s = slug();
      const res = await h.app.inject({
        method: 'POST',
        url: CATEGORIES,
        cookies: ADMIN,
        payload: { name: { en: `Event ${s}` }, slug: s },
      });
      expect(res.statusCode, res.body).toBe(201);
      const id = (res.json() as { data: { id: string } }).data.id;

      await vi.waitFor(() => expect(created).toContain(id));
      await vi.waitFor(() => expect(revalidated.slice(flushesBefore)).toContainEqual(['catalog:categories']));

      const viaPort = await asAdmin(() => port.create({ name: { en: `Event port ${s}` }, slug: `${s}-port` }));
      await vi.waitFor(() => expect(created).toContain(viaPort.id));
    });

    it('a refused create announces nothing', async () => {
      const s = slug();
      await asAdmin(() => port.create({ name: { en: `Taken ${s}` }, slug: s }));
      const before = created.length;
      await expect(asAdmin(() => port.create({ name: { en: `Taken again ${s}` }, slug: s }))).rejects.toMatchObject({
        statusCode: 409,
      });
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(created.length).toBe(before);
    });

    it('a delete announces category.deleted.v1, flushes the navigation cache and marks the category’s products for re-indexing', async () => {
      const s = slug();
      const category = await asAdmin(() => port.create({ name: { en: `Doomed ${s}` }, slug: s }));
      const product = await h.app.inject({
        method: 'POST',
        url: '/api/v1/admin/catalog/products',
        cookies: ADMIN,
        payload: {
          sku: `CCD-${stamp}-${seq++}`,
          type: 'simple',
          name: `Product in ${s}`,
          description: 'desc',
          categoryIds: [category.id],
          attributeValues: {},
          visibility: 'public',
        },
      });
      expect(product.statusCode, product.body).toBe(201);
      const productId = (product.json() as { data: { id: string } }).data.id;
      const projected = async () =>
        (await read.listAssignmentsForProducts([productId], { activeOnly: true })).map((row) => row.categoryId);
      expect(await projected()).toContain(category.id);

      const flushesBefore = revalidated.length;
      const res = await h.app.inject({ method: 'DELETE', url: `${CATEGORIES}/${category.id}`, cookies: ADMIN });
      expect(res.statusCode, res.body).toBe(204);

      await vi.waitFor(() => expect(deleted).toContain(category.id));
      await vi.waitFor(() => expect(revalidated.slice(flushesBefore)).toContainEqual(['catalog:categories']));
      await vi.waitFor(() => expect(reindexed).toContain(category.id));

      // The re-index projects the product without the deleted category's slug;
      // the structural read still answers the assignment.
      expect(await projected()).not.toContain(category.id);
      expect((await read.listAssignmentsForProducts([productId])).map((row) => row.categoryId)).toContain(category.id);
      expect(await read.listProductIdsInSubtree(category.id)).toContain(productId);

      const viaPort = await asAdmin(() => port.create({ name: { en: `Doomed port ${s}` }, slug: `${s}-port` }));
      await asAdmin(() => port.delete(viaPort.id));
      await vi.waitFor(() => expect(deleted).toContain(viaPort.id));
      await vi.waitFor(() => expect(reindexed).toContain(viaPort.id));
    });

    it('a refused delete announces nothing', async () => {
      const parent = await asAdmin(() => port.create({ name: { en: 'Parent' }, slug: slug() }));
      await asAdmin(() => port.create({ name: { en: 'Child' }, slug: slug(), parentCategoryId: parent.id }));
      await expect(asAdmin(() => port.delete(parent.id))).rejects.toMatchObject({ statusCode: 409 });
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(deleted).not.toContain(parent.id);
    });
  });
});
