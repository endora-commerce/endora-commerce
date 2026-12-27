import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import type { AdminProductVisibilityScope, BulkUpdateProductsRequest } from '@endora-commerce/contracts';
import { CommandBus } from '@endora-commerce/platform/commands';
import { EventBus } from '@endora-commerce/platform/events';
import { AuditLogService } from '@endora-commerce/platform/composition';
import { AuditLogEntry, effectiveState, type SalesChannelMembershipPort } from '@endora-commerce/platform/kernel';
import { withSystemScopeActingFor } from '@endora-commerce/platform/tenancy';
import {
  CatalogAdminService,
  type CatalogEventBus,
} from '../../../../packages/modules/catalog/dist/backend/services/catalog-admin.service.js';
import { CatalogBulkUpdateService } from '../../../../packages/modules/catalog/dist/backend/services/catalog-bulk-update.service.js';
import { BulkOperationService } from '../../../../packages/modules/catalog/dist/backend/services/bulk-operation.service.js';
import { ProductScopesService } from '../../../../packages/modules/catalog/dist/backend/services/product-scopes.service.js';
import {
  createCatalogAdminProductVisibility,
  SYSTEM_PRODUCT_SCOPE,
} from '../../../../packages/modules/catalog/dist/backend/services/admin-product-visibility.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { withModuleOff } from '../../helpers/off-state.js';
import { productFingerprint, setupCatalogVisibilityFixture, type CatalogVisibilityFixture } from '../../helpers/catalog-visibility-fixture.js';
import { forgetTestRoles, roleWith, scopePort } from '../product_visibility_rules/fixtures.js';

/**
 * Spec 202 T154 (FR-033, threat model TM-1, TM-3 (2)) — a bulk edit re-checks each product's
 * visibility **at its write**, not only in the batched read of its chunk (`preCheckChunk`, 25
 * products): "a queued operation MUST NOT write a product hidden from the user who requested it at
 * the moment of the write".
 *
 * A real `CatalogBulkUpdateService` over the test database, composed as `plugin.ts` composes it,
 * with one change: its catalog admin's chunk read (`hiddenProductIds`) answers "none hidden", while
 * the per-write check (`isProductHidden`) reads the real flags. A product the rules hide then
 * stands for one hidden after its chunk's read: only the per-write check can catch it.
 *
 * For each write kind — the item Command (status, visibility, categories), the archive, the
 * restore, the scope Command (`scopedStatus`) and the sales-channel membership — inline and queued
 * (`BulkOperationService.processById`, `bulk-operation.service.ts:490`): the hidden product's row,
 * scope cells and memberships are unchanged (`productFingerprint`), no audit entry and no
 * `product.updated.v1` name it, and it is reported `skipped`, `product_not_found`; the visible
 * product is written.
 *
 * Cost (SC-003): one visibility statement per product write for a restricted scope beyond the
 * chunk's one; none for the system scope, an unrestricted administrator or the module off.
 *
 * R9-N1: a product hidden between two writes of one bulk edit is `skipped`, `product_not_found`,
 * its earlier writes stay committed and audited, and its result names them in `changedFields` —
 * the same outcome in the result and in the run's summary audit entry.
 *
 * The attribute-value item field is covered by the unit tests
 * (`catalog-bulk-update.service.test.ts`); it is the same Command and the same gate as `visibility`.
 */
describe('bulk update — each product is re-checked inside its write (spec 202 T154, FR-033)', () => {
  let h: BackendServerHandle;
  let fx: CatalogVisibilityFixture;
  let visible: string;
  let hidden: string;
  let CH1: string;
  let CH3: string;
  /** A role that maps to nothing and holds no fail-closed code: unrestricted (`unmapped`). */
  let unrestrictedAdminUserId: string;

  const sql = <T extends object[]>(text: string, params: unknown[] = []) => h.orm.em.fork().getConnection().execute<T>(text, params);
  const auditCount = async (productId: string): Promise<number> => h.orm.em.fork().count(AuditLogEntry, { objectId: productId });

  /**
   * The services, wired as `plugin.ts` wires them; `chunkSaysNoneHidden` replaces the chunk read
   * only (a rig runs one chunk): the read just before the products join their channels is real. `hiddenAtWrite` (optional) answers the per-write check instead of the flags for the
   * asks it covers (1-based; past them, the real read): a product hidden between two writes.
   */
  function rig(options: { chunkSaysNoneHidden?: boolean; hiddenAtWrite?: (productId: string, ask: number) => boolean | undefined } = {}) {
    const em = (): EntityManager => h.orm.em.fork();
    const events = new EventBus();
    const audit = new AuditLogService(em);
    const commandBus = new CommandBus(h.orm, audit, events);
    const visibility = createCatalogAdminProductVisibility({
      isPresent: () => effectiveState.isPresent('product_visibility_rules'),
      port: () => scopePort(h),
    });
    const membership = (h.container.cradle as unknown as { salesChannelMembershipPort: SalesChannelMembershipPort })
      .salesChannelMembershipPort;
    const real = new CatalogAdminService(
      em,
      events as CatalogEventBus,
      audit,
      membership,
      commandBus,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      visibility,
    );
    const asks = new Map<string, number>();
    let chunkRead = false;
    const catalogAdmin = new Proxy(real, {
      get(target, property) {
        if (property === 'hiddenProductIds' && options.chunkSaysNoneHidden !== false && !chunkRead) {
          chunkRead = true;
          return async () => new Set<string>();
        }
        if (property === 'isProductHidden' && options.hiddenAtWrite) {
          return async (scope: AdminProductVisibilityScope, productId: string, txEm?: EntityManager) => {
            const ask = (asks.get(productId) ?? 0) + 1;
            asks.set(productId, ask);
            return options.hiddenAtWrite!(productId, ask) ?? target.isProductHidden(scope, productId, txEm);
          };
        }
        const value = Reflect.get(target, property, target) as unknown;
        return typeof value === 'function' ? (value as (...args: unknown[]) => unknown).bind(target) : value;
      },
    });
    const scopes = new ProductScopesService(em, membership, commandBus);
    const bulkUpdate = new CatalogBulkUpdateService(em, catalogAdmin, membership, audit, scopes);
    const bulkOps = new BulkOperationService(em, bulkUpdate, { events: events as CatalogEventBus, visibility }, commandBus);
    const announced: Array<{ productId: string; changedFields: string[] }> = [];
    events.on('product.updated.v1' as never, ((p: { productId: string; changedFields: string[] }) => {
      announced.push({ productId: p.productId, changedFields: p.changedFields });
    }) as never);
    return { bulkUpdate, bulkOps, visibility, announced, audit };
  }

  type Rig = ReturnType<typeof rig>;

  /** Inline: the request path's call, acting for the restricted administrator. */
  const inline = async (r: Rig, adminUserId: string, fields: BulkUpdateProductsRequest['fields'], productIds = [visible, hidden]) => {
    const scope = await r.visibility.scopeFor(adminUserId);
    return withSystemScopeActingFor(adminUserId, 'spec 202 T154 inline bulk edit', () =>
      r.bulkUpdate.bulkUpdate(scope, { productIds, fields } as BulkUpdateProductsRequest),
    );
  };

  /** Queued: the operation is stored, then the worker runs it for its requester. */
  const queued = async (r: Rig, adminUserId: string, fields: BulkUpdateProductsRequest['fields'], productIds = [visible, hidden]) => {
    const op = await r.bulkOps.create({ requestedByAdminUserId: adminUserId, payload: { productIds, fields } as never });
    return op.id;
  };

  /** Count the statements that read a product's visibility under a `sql` predicate (`hiddenProductIds`). */
  async function visibilityStatements<T>(work: () => Promise<T>): Promise<{ count: number; result: T }> {
    const conn = h.orm.em.getConnection() as unknown as { execute: (...args: unknown[]) => Promise<unknown> };
    const original = conn.execute.bind(conn);
    let count = 0;
    conn.execute = (...args: unknown[]) => {
      const query = args[0];
      const text = typeof query === 'string' ? query : String((query as { toString(): string } | undefined)?.toString?.() ?? '');
      if (/from "products"\s+where "id" = any\(\?::uuid\[\]\) and not coalesce\(/.test(text)) count += 1;
      return original(...args);
    };
    try {
      const result = await work();
      return { count, result };
    } finally {
      conn.execute = original;
    }
  }

  /** Put both products back where every case starts: active, public, not archived, no CH1 cell, not on CH3. */
  async function reset(): Promise<void> {
    for (const id of [visible, hidden]) {
      await sql(`update "products" set "status" = 'active', "visibility" = 'public', "archived_at" = null where "id" = ?`, [id]);
      await sql(`delete from "product_channel_language_scopes" where "product_id" = ?`, [id]);
      await sql(`delete from "product_channel_scopes" where "product_id" = ?`, [id]);
      await sql(`delete from "sales_channel_products" where "product_id" = ? and "sales_channel_id" = ?`, [id, CH3]);
      await sql(`delete from "product_categories" where "product_id" = ? and "category_id" = ?`, [id, fx.f.categories.bolts]);
    }
  }

  beforeAll(async () => {
    h = await setupBackendServer();
    fx = await setupCatalogVisibilityFixture(h);
    visible = fx.visible.id;
    hidden = fx.hidden.id;
    CH1 = fx.f.channels.CH1.id;
    CH3 = fx.f.channels.CH3.id;
    const membership = (h.container.cradle as unknown as { salesChannelMembershipPort: SalesChannelMembershipPort })
      .salesChannelMembershipPort;
    // Both on CH1, so a channel status there is a write the scope Command makes, not `scope_invalid`.
    for (const id of [visible, hidden]) await membership.addToChannel(CH1, 'product', id);
    unrestrictedAdminUserId = (await roleWith(h, ['catalog:read', 'catalog:write'], 'cvu')).adminUserId;
  }, 5 * 60_000);

  beforeEach(async () => {
    await reset();
  });

  afterAll(async () => {
    if (fx) await reset();
    await fx?.teardown();
    forgetTestRoles();
    await teardownBackendServer(h);
  });

  /** Archived first, so the restore has something to restore. */
  const archiveBoth = async () => {
    for (const id of [visible, hidden]) await sql(`update "products" set "archived_at" = now() where "id" = ?`, [id]);
  };

  const kinds: ReadonlyArray<{
    name: string;
    fields: () => BulkUpdateProductsRequest['fields'];
    setup?: () => Promise<void>;
    /** What the visible product looks like once written. */
    written: (productId: string) => Promise<boolean>;
  }> = [
    {
      name: 'status (item Command)',
      fields: () => ({ status: 'inactive' }),
      written: async (id) => (await sql<Array<{ status: string }>>(`select "status" from "products" where "id" = ?`, [id]))[0]!.status === 'inactive',
    },
    {
      name: 'visibility (item Command)',
      fields: () => ({ visibility: 'logged_in_only' }),
      written: async (id) =>
        (await sql<Array<{ visibility: string }>>(`select "visibility" from "products" where "id" = ?`, [id]))[0]!.visibility === 'logged_in_only',
    },
    {
      name: 'categories (item Command)',
      fields: () => ({ categories: { mode: 'add', categoryIds: [fx.f.categories.bolts] } }),
      written: async (id) =>
        (
          await sql<Array<{ n: number }>>(`select count(*)::int as n from "product_categories" where "product_id" = ? and "category_id" = ?`, [
            id,
            fx.f.categories.bolts,
          ])
        )[0]!.n === 1,
    },
    {
      name: 'archive',
      fields: () => ({ archived: true }),
      written: async (id) => (await sql<Array<{ a: boolean }>>(`select "archived_at" is not null as a from "products" where "id" = ?`, [id]))[0]!.a,
    },
    {
      name: 'restore',
      fields: () => ({ archived: false }),
      setup: archiveBoth,
      written: async (id) => (await sql<Array<{ a: boolean }>>(`select "archived_at" is null as a from "products" where "id" = ?`, [id]))[0]!.a,
    },
    {
      name: 'scopedStatus (scope Command)',
      fields: () => ({ scopedStatus: { channelId: CH1, languageCode: null, value: 'inactive' } }),
      written: async (id) =>
        (
          await sql<Array<{ status: string | null }>>(`select "status" from "product_channel_scopes" where "product_id" = ? and "sales_channel_id" = ?`, [
            id,
            CH1,
          ])
        )[0]?.status === 'inactive',
    },
    {
      name: 'salesChannels (membership)',
      fields: () => ({ salesChannels: { mode: 'add', channelIds: [CH3] } }),
      written: async (id) =>
        (
          await sql<Array<{ n: number }>>(`select count(*)::int as n from "sales_channel_products" where "product_id" = ? and "sales_channel_id" = ?`, [
            id,
            CH3,
          ])
        )[0]!.n === 1,
    },
  ];

  describe.each(kinds)('$name', (kind) => {
    it('inline: the hidden product is not written, audited nor announced, and is reported not found', async () => {
      await kind.setup?.();
      const r = rig();
      const before = await productFingerprint(h, hidden);
      const auditsBefore = await auditCount(hidden);
      const result = await inline(r, fx.restricted.adminUserId, kind.fields());
      expect(result.results.find((o) => o.productId === hidden), JSON.stringify(result)).toEqual({
        productId: hidden,
        status: 'skipped',
        reason: 'product_not_found',
      });
      expect(result.results.find((o) => o.productId === visible), JSON.stringify(result)).toMatchObject({ status: 'succeeded' });
      expect(await productFingerprint(h, hidden)).toEqual(before);
      expect(await auditCount(hidden)).toBe(auditsBefore);
      expect(r.announced.filter((e) => e.productId === hidden)).toEqual([]);
      expect(await kind.written(visible)).toBe(true);
    });

    it('queued: the worker resolves the requester at execution and re-checks each product at its write', async () => {
      await kind.setup?.();
      const r = rig();
      const op = await queued(r, fx.restricted.adminUserId, kind.fields());
      const before = await productFingerprint(h, hidden);
      const auditsBefore = await auditCount(hidden);
      await r.bulkOps.processById(op);
      const done = await r.bulkOps.get(SYSTEM_PRODUCT_SCOPE, op);
      expect(done?.status, JSON.stringify(done)).toBe('completed');
      expect({ succeeded: done?.succeeded, skipped: done?.skipped, failed: done?.failed }, JSON.stringify(done)).toEqual({
        succeeded: 1,
        skipped: 1,
        failed: 0,
      });
      expect(await productFingerprint(h, hidden)).toEqual(before);
      expect(await auditCount(hidden)).toBe(auditsBefore);
      expect(r.announced.filter((e) => e.productId === hidden)).toEqual([]);
      expect(await kind.written(visible)).toBe(true);
    });
  });

  describe('cost: one visibility statement per product write, and only for a scope that narrows (SC-003)', () => {
    it('restricted: the chunk\'s one statement, then one per product write', async () => {
      // The real chunk read here: it reads the hidden product as hidden, so only the visible one is written.
      const r = rig({ chunkSaysNoneHidden: false });
      const { count, result } = await visibilityStatements(() => inline(r, fx.restricted.adminUserId, { visibility: 'logged_in_only' }, [visible]));
      expect(result.summary.succeeded, JSON.stringify(result)).toBe(1);
      expect(count).toBe(1 + 1);
    });

    it('restricted: an item, a membership and a scope write of one product cost three, beside the chunk\'s one', async () => {
      const r = rig({ chunkSaysNoneHidden: false });
      const { count, result } = await visibilityStatements(() =>
        inline(
          r,
          fx.restricted.adminUserId,
          {
            visibility: 'logged_in_only',
            salesChannels: { mode: 'add', channelIds: [CH3] },
            scopedStatus: { channelId: CH1, languageCode: null, value: 'inactive' },
          },
          [visible],
        ),
      );
      expect(result.results[0], JSON.stringify(result)).toMatchObject({ status: 'succeeded' });
      expect(count).toBe(1 + 3);
    });

    it('the system scope: none', async () => {
      const r = rig({ chunkSaysNoneHidden: false });
      const { count, result } = await visibilityStatements(() =>
        withSystemScopeActingFor(fx.restricted.adminUserId, 'spec 202 T154 system scope', () =>
          r.bulkUpdate.bulkUpdate(SYSTEM_PRODUCT_SCOPE, { productIds: [visible, hidden], fields: { visibility: 'logged_in_only' } }),
        ),
      );
      expect(result.summary.succeeded, JSON.stringify(result)).toBe(2);
      expect(count).toBe(0);
    });

    it('an unrestricted administrator: none', async () => {
      const r = rig({ chunkSaysNoneHidden: false });
      expect((await r.visibility.scopeFor(unrestrictedAdminUserId)).kind).toBe('unrestricted');
      const { count, result } = await visibilityStatements(() => inline(r, unrestrictedAdminUserId, { visibility: 'logged_in_only' }));
      expect(result.summary.succeeded, JSON.stringify(result)).toBe(2);
      expect(count).toBe(0);
    });

    it('pin: with product_visibility_rules deactivated, today\'s writes and no visibility statement', async () => {
      await withModuleOff('product_visibility_rules', 'deactivated', async () => {
        const r = rig({ chunkSaysNoneHidden: false });
        const { count, result } = await visibilityStatements(() => inline(r, fx.restricted.adminUserId, { visibility: 'logged_in_only' }));
        expect(result.summary.succeeded, JSON.stringify(result)).toBe(2);
        expect(count).toBe(0);
      });
      expect(await kinds[1]!.written(hidden)).toBe(true);
    });
  });

  describe('R9-N1: a product hidden between two writes of one bulk edit', () => {
    it('is skipped as not found; its earlier write stays committed and audited, and the result and the summary audit both name it', async () => {
      // Visible at its item write (the first ask), hidden by the rules from its membership write on.
      const r = rig({ hiddenAtWrite: (id, ask) => (id === hidden && ask === 1 ? false : undefined) });
      const itemAuditsBefore = await h.orm.em.fork().count(AuditLogEntry, { objectId: hidden, action: 'product.bulk_update.item' });
      const result = await inline(r, fx.restricted.adminUserId, {
        visibility: 'logged_in_only',
        salesChannels: { mode: 'add', channelIds: [CH3] },
        scopedStatus: { channelId: CH1, languageCode: null, value: 'inactive' },
      });
      const outcome = result.results.find((o) => o.productId === hidden);
      expect(outcome, JSON.stringify(result)).toEqual({
        productId: hidden,
        status: 'skipped',
        reason: 'product_not_found',
        changedFields: ['visibility'],
      });
      // The item write committed, under its own audit entry and announcement.
      expect(await kinds[1]!.written(hidden)).toBe(true);
      expect(await h.orm.em.fork().count(AuditLogEntry, { objectId: hidden, action: 'product.bulk_update.item' })).toBe(itemAuditsBefore + 1);
      expect(r.announced.filter((e) => e.productId === hidden)).toEqual([{ productId: hidden, changedFields: ['visibility'] }]);
      // Neither later write did.
      expect(await kinds[6]!.written(hidden)).toBe(false);
      expect(await kinds[5]!.written(hidden)).toBe(false);
      // The run's summary entry records the same outcome the result reports.
      const summary = await h.orm.em.fork().findOne(AuditLogEntry, { action: 'product.bulk_update', objectId: result.bulkOperationId });
      expect(summary?.stateAfter?.['perProductOutcomes']).toEqual(result.results);
    });
  });
});
