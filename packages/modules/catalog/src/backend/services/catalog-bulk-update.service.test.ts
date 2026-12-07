import { describe, expect, it } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import { ERROR_CODES, type PatchProductScopesRequest } from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';
import { CatalogBulkUpdateService, scopedStatusPatch, type BulkScopedStatusWriter } from './catalog-bulk-update.service.js';
import type { CatalogAdminService } from './catalog-admin.service.js';
import { SYSTEM_PRODUCT_SCOPE } from './admin-product-visibility.js';

/**
 * Feature 163, Phase 10 (T074, FR-050, FR-051) — bulk scoped status: the request a
 * product's scope write is translated into, and the per-product outcome each answer of
 * the scope write maps to. The database half is
 * `backend/test/contract/catalog/products-bulk-scoped-status.test.ts` [PG].
 */

const C = '11111111-2222-4333-8444-555555555555';
const P1 = '21111111-2222-4333-8444-555555555555';
const P2 = '31111111-2222-4333-8444-555555555555';

describe('scopedStatusPatch', () => {
  it('a channel scope writes the channel row status', () => {
    expect(scopedStatusPatch({ channelId: C, languageCode: null, value: 'inactive' })).toEqual({
      channels: [{ channelId: C, status: 'inactive' }],
    });
  });

  it('a channel × language scope writes one language status', () => {
    expect(scopedStatusPatch({ channelId: C, languageCode: 'de-DE', value: 'active' })).toEqual({
      channels: [{ channelId: C, languageStatuses: [{ languageCode: 'de-DE', status: 'active' }] }],
    });
  });

  it('inherit removes the override at that scope, in the write encoding (FR-012, FR-116)', () => {
    expect(scopedStatusPatch({ channelId: C, languageCode: null, value: 'inherit' })).toEqual({
      channels: [{ channelId: C, status: { inherit: true } }],
    });
    expect(scopedStatusPatch({ channelId: C, languageCode: 'pl-PL', value: 'inherit' })).toEqual({
      channels: [{ channelId: C, languageStatuses: [{ languageCode: 'pl-PL', status: { inherit: true } }] }],
    });
  });
});

describe('CatalogBulkUpdateService — fields.scopedStatus', () => {
  function service(write: BulkScopedStatusWriter['writeStatusForBulkEdit']): {
    svc: CatalogBulkUpdateService;
    calls: Array<{ productId: string; request: PatchProductScopesRequest }>;
  } {
    const calls: Array<{ productId: string; request: PatchProductScopesRequest }> = [];
    const em = { findOne: async (_entity: unknown, where: { id: string }) => ({ id: where.id, attributeSetId: 'set' }) };
    const svc = new CatalogBulkUpdateService(
      () => em as unknown as EntityManager,
      { hasCommandBus: () => true, isProductHidden: async () => false, completenessMode: async () => 'warn' } as unknown as CatalogAdminService,
      undefined,
      undefined,
      {
        writeStatusForBulkEdit: async (productId, request, options) => {
          calls.push({ productId, request });
          return write(productId, request, options);
        },
      },
    );
    return { svc, calls };
  }

  it('writes the one scope per product and reports changedFields [scopedStatus]', async () => {
    const { svc, calls } = service(async () => ({ changedFields: ['scopedStatus'], warnings: [] }));
    const result = await svc.bulkUpdate(SYSTEM_PRODUCT_SCOPE, {
      productIds: [P1, P2],
      fields: { scopedStatus: { channelId: C, languageCode: 'de-DE', value: 'inactive' } },
    });
    expect(calls.map((call) => call.productId)).toEqual([P1, P2]);
    expect(calls[0]!.request).toEqual({
      channels: [{ channelId: C, languageStatuses: [{ languageCode: 'de-DE', status: 'inactive' }] }],
    });
    expect(result.results).toEqual([
      { productId: P1, status: 'succeeded', changedFields: ['scopedStatus'] },
      { productId: P2, status: 'succeeded', changedFields: ['scopedStatus'] },
    ]);
  });

  it('a product already holding the value succeeds with changedFields []', async () => {
    const { svc } = service(async () => ({ changedFields: [], warnings: [] }));
    const result = await svc.bulkUpdate(SYSTEM_PRODUCT_SCOPE, {
      productIds: [P1],
      fields: { scopedStatus: { channelId: C, languageCode: null, value: 'active' } },
    });
    expect(result.results).toEqual([{ productId: P1, status: 'succeeded', changedFields: [] }]);
  });

  it.each([
    ['not_a_member', { channelId: C, reason: 'not_a_member' }],
    ['language_not_offered', { channelId: C, languageCode: 'de-DE', reason: 'language_not_offered' }],
  ])('a product the scope does not fit (%s) is skipped as scope_invalid, never added (FR-051)', async (_name, details) => {
    const { svc } = service(async () => {
      throw new HttpError(422, ERROR_CODES.SCOPE_INVALID, 'The product is not a member of this sales channel.', details);
    });
    const result = await svc.bulkUpdate(SYSTEM_PRODUCT_SCOPE, {
      productIds: [P1],
      fields: { scopedStatus: { channelId: C, languageCode: 'de-DE', value: 'active' } },
    });
    expect(result.results).toEqual([
      {
        productId: P1,
        status: 'skipped',
        reason: 'scope_invalid',
        details: { code: ERROR_CODES.SCOPE_INVALID, message: 'The product is not a member of this sales channel.' },
      },
    ]);
    expect(result.summary).toEqual({ succeeded: 0, skipped: 1, failed: 0, total: 1 });
  });

  it('a concurrent write on the product reports concurrent_modification', async () => {
    const { svc } = service(async () => {
      throw new HttpError(409, ERROR_CODES.VERSION_CONFLICT, 'changed by another request');
    });
    const result = await svc.bulkUpdate(SYSTEM_PRODUCT_SCOPE, {
      productIds: [P1],
      fields: { scopedStatus: { channelId: C, languageCode: null, value: 'inactive' } },
    });
    expect(result.results[0]).toMatchObject({ status: 'failed', reason: 'concurrent_modification' });
  });

  it('without a scope writer the request fails per product rather than silently doing nothing', async () => {
    const em = { findOne: async (_entity: unknown, where: { id: string }) => ({ id: where.id, attributeSetId: 'set' }) };
    const svc = new CatalogBulkUpdateService(
      () => em as unknown as EntityManager,
      { hasCommandBus: () => true, isProductHidden: async () => false, completenessMode: async () => undefined } as unknown as CatalogAdminService,
    );
    const result = await svc.bulkUpdate(SYSTEM_PRODUCT_SCOPE, {
      productIds: [P1],
      fields: { scopedStatus: { channelId: C, languageCode: null, value: 'inactive' } },
    });
    expect(result.results[0]).toMatchObject({ status: 'failed', reason: 'validation_failed' });
  });
});

describe('CatalogBulkUpdateService — the completeness gate (FR-061, US6 #4)', () => {
  const em = { findOne: async (_entity: unknown, where: { id: string }) => ({ id: where.id, attributeSetId: 'set' }) };
  const incomplete = (): HttpError =>
    new HttpError(422, ERROR_CODES.SCOPE_INCOMPLETE, 'missing', {
      pairs: [{ channelId: C, languageCode: 'de-DE', missing: ['name'] }],
    });

  it('reads the mode once per run and passes it to every scope write', async () => {
    let reads = 0;
    const modes: unknown[] = [];
    const svc = new CatalogBulkUpdateService(
      () => em as unknown as EntityManager,
      {
        hasCommandBus: () => true, isProductHidden: async () => false,
        completenessMode: async () => {
          reads += 1;
          return 'refuse';
        },
      } as unknown as CatalogAdminService,
      undefined,
      undefined,
      {
        writeStatusForBulkEdit: async (_id, _request, options) => {
          modes.push(options?.completeness);
          return { changedFields: ['scopedStatus'], warnings: [] };
        },
      },
    );
    await svc.bulkUpdate(SYSTEM_PRODUCT_SCOPE, {
      productIds: [P1, P2],
      fields: { scopedStatus: { channelId: C, languageCode: 'de-DE', value: 'active' } },
    });
    expect(reads).toBe(1);
    expect(modes).toEqual(['refuse', 'refuse']);
  });

  it('refuse: a failing product is skipped as completeness_gate, the passing one changes', async () => {
    const svc = new CatalogBulkUpdateService(
      () => em as unknown as EntityManager,
      { hasCommandBus: () => true, isProductHidden: async () => false, completenessMode: async () => 'refuse' } as unknown as CatalogAdminService,
      undefined,
      undefined,
      {
        writeStatusForBulkEdit: async (id) => {
          if (id === P1) throw incomplete();
          return { changedFields: ['scopedStatus'], warnings: [] };
        },
      },
    );
    const result = await svc.bulkUpdate(SYSTEM_PRODUCT_SCOPE, {
      productIds: [P1, P2],
      fields: { scopedStatus: { channelId: C, languageCode: 'de-DE', value: 'active' } },
    });
    expect(result.results).toEqual([
      {
        productId: P1,
        status: 'skipped',
        reason: 'completeness_gate',
        details: { code: ERROR_CODES.SCOPE_INCOMPLETE, message: 'missing' },
      },
      { productId: P2, status: 'succeeded', changedFields: ['scopedStatus'] },
    ]);
  });

  it('warn: the product succeeds and its result carries details.code SCOPE_INCOMPLETE', async () => {
    const svc = new CatalogBulkUpdateService(
      () => em as unknown as EntityManager,
      { hasCommandBus: () => true, isProductHidden: async () => false, completenessMode: async () => 'warn' } as unknown as CatalogAdminService,
      undefined,
      undefined,
      {
        writeStatusForBulkEdit: async () => ({
          changedFields: ['scopedStatus'],
          warnings: [{ kind: 'completeness', channelId: C, languageCode: 'de-DE', missing: ['name'] }],
        }),
      },
    );
    const result = await svc.bulkUpdate(SYSTEM_PRODUCT_SCOPE, {
      productIds: [P1],
      fields: { scopedStatus: { channelId: C, languageCode: 'de-DE', value: 'active' } },
    });
    expect(result.results).toEqual([
      { productId: P1, status: 'succeeded', changedFields: ['scopedStatus'], details: { code: ERROR_CODES.SCOPE_INCOMPLETE } },
    ]);
  });

  it('a bulk global status runs the gate through the product update, with the mode read once', async () => {
    let reads = 0;
    const gates: unknown[] = [];
    const svc = new CatalogBulkUpdateService(
      () => em as unknown as EntityManager,
      {
        hasCommandBus: () => true, isProductHidden: async () => false,
        completenessMode: async () => {
          reads += 1;
          return 'refuse';
        },
        updateProductForBulkEdit: async (id: string, _req: unknown, gate: { completeness?: string }) => {
          gates.push(gate?.completeness);
          if (id === P1) throw incomplete();
          return {};
        },
      } as unknown as CatalogAdminService,
    );
    const result = await svc.bulkUpdate(SYSTEM_PRODUCT_SCOPE, { productIds: [P1, P2], fields: { status: 'active' } });
    expect(reads).toBe(1);
    expect(gates).toEqual(['refuse', 'refuse']);
    expect(result.results[0]).toMatchObject({ productId: P1, status: 'skipped', reason: 'completeness_gate' });
    expect(result.results[1]).toMatchObject({ productId: P2, status: 'succeeded', changedFields: ['status'] });
  });

  it('a bulk edit touching no status reads no mode', async () => {
    let reads = 0;
    const svc = new CatalogBulkUpdateService(
      () => em as unknown as EntityManager,
      {
        hasCommandBus: () => true, isProductHidden: async () => false,
        completenessMode: async () => {
          reads += 1;
          return 'refuse';
        },
        updateProductForBulkEdit: async () => ({}),
      } as unknown as CatalogAdminService,
    );
    await svc.bulkUpdate(SYSTEM_PRODUCT_SCOPE, { productIds: [P1], fields: { visibility: 'public' } });
    expect(reads).toBe(0);
  });
});

describe('CatalogBulkUpdateService — every product write is the audited product.bulk_update.item Command (issue #241, D-300.8)', () => {
  const em = { findOne: async (_entity: unknown, where: { id: string }) => ({ id: where.id, attributeSetId: 'set' }) };

  it('runs updateProductForBulkEdit per product with the gate, never updateProductAudited nor the unaudited updateProduct', async () => {
    const audited: Array<{ id: string; req: unknown; gate: unknown }> = [];
    const unaudited: string[] = [];
    const svc = new CatalogBulkUpdateService(
      () => em as unknown as EntityManager,
      {
        hasCommandBus: () => true, isProductHidden: async () => false,
        completenessMode: async () => 'warn',
        updateProductForBulkEdit: async (id: string, req: unknown, gate: unknown) => {
          audited.push({ id, req, gate });
          return {};
        },
        updateProduct: async (id: string) => {
          unaudited.push(id);
          return {};
        },
        // D-300.8 — `product.update`, whose module hooks a bulk edit must not reach.
        updateProductAudited: async (id: string) => {
          unaudited.push(`product.update:${id}`);
          return {};
        },
      } as unknown as CatalogAdminService,
    );
    const result = await svc.bulkUpdate(
      SYSTEM_PRODUCT_SCOPE,
      { productIds: [P1, P2], fields: { status: 'inactive', visibility: 'logged_in_only' } },
      { actorAdminUserId: 'admin-1' },
    );
    expect(unaudited).toEqual([]);
    expect(audited.map((call) => call.id)).toEqual([P1, P2]);
    expect(audited[0]!.req).toEqual({ status: 'inactive', visibility: 'logged_in_only' });
    expect(audited[0]!.gate).toMatchObject({ completeness: 'warn' });
    expect(result.summary).toEqual({ succeeded: 2, skipped: 0, failed: 0, total: 2 });
  });
});

describe('CatalogBulkUpdateService — fails closed without a Command Bus (issue #241)', () => {
  it('refuses the whole run before any product is read or written', async () => {
    const reads: string[] = [];
    const writes: string[] = [];
    const em = {
      findOne: async (_entity: unknown, where: { id: string }) => {
        reads.push(where.id);
        return { id: where.id, attributeSetId: 'set' };
      },
    };
    const svc = new CatalogBulkUpdateService(
      () => em as unknown as EntityManager,
      {
        hasCommandBus: () => false,
        completenessMode: async () => undefined,
        updateProductForBulkEdit: async (id: string) => {
          writes.push(id);
          return {};
        },
      } as unknown as CatalogAdminService,
    );
    await expect(svc.bulkUpdate(SYSTEM_PRODUCT_SCOPE, { productIds: [P1, P2], fields: { visibility: 'public' } })).rejects.toThrow(
      /Command Bus/,
    );
    expect(reads).toEqual([]);
    expect(writes).toEqual([]);
  });
});

describe('CatalogBulkUpdateService — a product hidden from the scope is re-checked at its write (spec 202, TM-3 (2))', () => {
  it('skips a hidden product as not found and writes only the visible one', async () => {
    const em = { findOne: async (_entity: unknown, where: { id: string }) => ({ id: where.id, attributeSetId: 'set' }) };
    const written: string[] = [];
    const asked: Array<{ scope: unknown; id: string }> = [];
    const restricted = { kind: 'restricted', roleId: 'r', category: { id: 'c', name: 'C' }, conditions: [] } as const;
    const svc = new CatalogBulkUpdateService(
      () => em as unknown as EntityManager,
      {
        hasCommandBus: () => true,
        isProductHidden: async (scope: unknown, id: string) => {
          asked.push({ scope, id });
          return id === P2;
        },
        completenessMode: async () => undefined,
        updateProductForBulkEdit: async (id: string) => {
          written.push(id);
          return {};
        },
      } as unknown as CatalogAdminService,
    );
    const result = await svc.bulkUpdate(restricted, { productIds: [P1, P2], fields: { visibility: 'public' } });
    expect(written).toEqual([P1]);
    expect(result.results.find((r) => r.productId === P2)).toMatchObject({ status: 'skipped', reason: 'product_not_found' });
    expect(asked.map((a) => a.scope)).toEqual([restricted, restricted]);
  });
});

describe('CatalogBulkUpdateService — never switches on a product on a governed channel (spec 202 FR-059, owner 2026-11-30)', () => {
  const G = '41111111-2222-4333-8444-555555555555';
  const F = '51111111-2222-4333-8444-555555555555';
  const RULE = 'Website rule';

  /**
   * P1 is on the governed channel G, P2 on the free channel F. `stored` is each product's global
   * status; `cells` its stored channel status on G. `governing` = false stands for the module off:
   * the kernel answers "not governed" (FR-073).
   */
  function rig(options: {
    stored?: Record<string, 'active' | 'inactive'>;
    cells?: Record<string, 'active' | 'inactive' | null>;
    /** The cells the scope Command reads on its own transaction; `cells` when absent. */
    txCells?: Record<string, 'active' | 'inactive' | null>;
    archived?: Record<string, boolean>;
    governing?: boolean;
    membership?: boolean;
    /** The governor cannot answer (`isGoverned` throws). */
    governorFails?: boolean;
  } = {}) {
    const stored = { [P1]: 'inactive', [P2]: 'inactive', ...options.stored } as Record<string, 'active' | 'inactive'>;
    const finder = (cells: Record<string, 'active' | 'inactive' | null> | undefined) =>
      async (entity: { name?: string }, where: Record<string, string>) =>
        entity.name === 'ProductChannelScope'
          ? cells?.[where.productId!] !== undefined
            ? { status: cells[where.productId!] }
            : null
          : { id: where.id, attributeSetId: 'set', status: stored[where.id!], archivedAt: options.archived?.[where.id!] ? new Date() : null };
    const commandEm = { name: 'command', findOne: finder(options.txCells ?? options.cells) } as unknown as EntityManager;
    const em = { findOne: finder(options.cells) };
    const written: string[] = [];
    const restored: string[] = [];
    const scoped: string[] = [];
    const governedAsked: Array<{ channelId: string; em: unknown }> = [];
    const admin = {
      hasCommandBus: () => true,
      isProductHidden: async () => false,
      completenessMode: async () => undefined,
      // What `#applyProductUpdate` does with the gate: asked on the Command's em, inside the write,
      // when the write switches the product on (catalog-admin-bulk-reactivation.test.ts).
      updateProductForBulkEdit: async (
        id: string,
        req: { status?: string },
        gate?: { beforeReactivation?: (em: EntityManager) => Promise<void> },
      ) => {
        if (req.status === 'active' && stored[id] === 'inactive') await gate?.beforeReactivation?.(commandEm);
        written.push(id);
        return {};
      },
      // What `#archiveCommand` does with the gate on the bulk restore: asked on the Command's em when
      // the restore switches the product on (archived, global status active).
      restoreProductForBulkEdit: async (id: string, gate?: { beforeReactivation?: (em: EntityManager) => Promise<void> }) => {
        const archived = options.archived?.[id] === true;
        if (archived && stored[id] === 'active') await gate?.beforeReactivation?.(commandEm);
        restored.push(id);
        return { product: {}, changed: archived };
      },
    } as unknown as CatalogAdminService;
    const membership = {
      listChannelsForEntity: async (_type: string, id: string) => [{ id: id === P1 ? G : F }],
      isGoverned: async (_type: string, channelId: string, opts?: { em?: unknown }) => {
        governedAsked.push({ channelId, em: opts?.em });
        if (options.governorFails) throw new Error('governor unavailable');
        return options.governing !== false && channelId === G ? { ruleLabel: RULE } : null;
      },
    };
    const svc = new CatalogBulkUpdateService(
      () => em as unknown as EntityManager,
      admin,
      options.membership === false ? undefined : (membership as never),
      undefined,
      {
        // What the scope Command does with `beforeWrite`: asked on its em after the row lock, before
        // anything is written.
        writeStatusForBulkEdit: async (productId, _request, opts) => {
          await opts?.beforeWrite?.(commandEm);
          scoped.push(productId);
          return { changedFields: ['scopedStatus'], warnings: [] };
        },
      },
    );
    return { svc, written, restored, scoped, governedAsked, commandEm };
  }

  const refused = (productId: string) => ({
    productId,
    status: 'failed',
    reason: 'governed_reactivation',
    details: { code: ERROR_CODES.PRODUCT_REACTIVATION_GOVERNED, message: expect.stringContaining('product editor') },
  });

  it.each([
    ['inline', {}],
    ['queued (the worker passes skipBatchLimit)', { skipBatchLimit: true }],
  ])('%s: status inactive → active fails the governed-channel member and writes the other product', async (_path, opts) => {
    const { svc, written, governedAsked, commandEm } = rig();
    const result = await svc.bulkUpdate(SYSTEM_PRODUCT_SCOPE, { productIds: [P1, P2], fields: { status: 'active' } }, undefined, opts);
    expect(result.results).toEqual([refused(P1), { productId: P2, status: 'succeeded', changedFields: ['status'] }]);
    expect(result.summary).toEqual({ succeeded: 1, skipped: 0, failed: 1, total: 2 });
    // P1's write was refused inside its Command (rolled back); only P2 was written.
    expect(written).toEqual([P2]);
    // Asked inside the write's transaction, on its em.
    expect(governedAsked.every((a) => a.em === commandEm)).toBe(true);
  });

  it('an already active product, an inactive edit, or no status edit is not refused', async () => {
    const { svc, written } = rig({ stored: { [P1]: 'active' } });
    const result = await svc.bulkUpdate(SYSTEM_PRODUCT_SCOPE, { productIds: [P1], fields: { status: 'active' } });
    expect(result.results[0]).toMatchObject({ status: 'succeeded' });
    const other = rig();
    await other.svc.bulkUpdate(SYSTEM_PRODUCT_SCOPE, { productIds: [P1], fields: { status: 'inactive' } });
    await other.svc.bulkUpdate(SYSTEM_PRODUCT_SCOPE, { productIds: [P1], fields: { returnable: true } });
    expect(written).toEqual([P1]);
    expect(other.written).toEqual([P1, P1]);
  });

  it.each([
    ['the module is off (nothing governed, FR-073)', { governing: false }],
    ['no membership port is composed', { membership: false }],
  ])('nothing is refused when %s', async (_name, options) => {
    const { svc, written } = rig(options);
    const result = await svc.bulkUpdate(SYSTEM_PRODUCT_SCOPE, { productIds: [P1, P2], fields: { status: 'active' } });
    expect(result.summary.failed).toBe(0);
    expect(written).toEqual([P1, P2]);
  });

  it('a channel status to active on the governed channel fails a member before anything is written', async () => {
    const { svc, written, scoped } = rig({ cells: { [P1]: 'inactive' } });
    const result = await svc.bulkUpdate(SYSTEM_PRODUCT_SCOPE, {
      productIds: [P1],
      fields: { visibility: 'public', scopedStatus: { channelId: G, languageCode: null, value: 'active' } },
    });
    expect(result.results).toEqual([refused(P1)]);
    // Refused before the item Command and the scope write: the visibility edit wrote nothing either.
    expect(written).toEqual([]);
    expect(scoped).toEqual([]);
  });

  it('inherit counts when it resolves to active (the global status is active), not when it resolves to inactive', async () => {
    const active = rig({ stored: { [P1]: 'active' }, cells: { [P1]: 'inactive' } });
    const r1 = await active.svc.bulkUpdate(SYSTEM_PRODUCT_SCOPE, {
      productIds: [P1],
      fields: { scopedStatus: { channelId: G, languageCode: null, value: 'inherit' } },
    });
    expect(r1.results).toEqual([refused(P1)]);
    const inactive = rig({ stored: { [P1]: 'inactive' }, cells: { [P1]: 'inactive' } });
    const r2 = await inactive.svc.bulkUpdate(SYSTEM_PRODUCT_SCOPE, {
      productIds: [P1],
      fields: { scopedStatus: { channelId: G, languageCode: null, value: 'inherit' } },
    });
    expect(r2.results[0]).toMatchObject({ status: 'succeeded' });
    expect(inactive.scoped).toEqual([P1]);
  });

  it.each([
    ['the cell is already active', { cells: { [P1]: 'active' as const } }, P1, G, null],
    ['the cell inherits an active global status', { stored: { [P1]: 'active' as const } }, P1, G, null],
    ['a language status (never a reactivation, H2 A)', { cells: { [P1]: 'inactive' as const } }, P1, G, 'pl-PL'],
    ['a non-member of the governed channel (stored pending admission, FR-093)', {}, P2, G, null],
    ['the module is off', { cells: { [P1]: 'inactive' as const }, governing: false }, P1, G, null],
  ])('a channel status to active is written when %s', async (_name, options, productId, channelId, languageCode) => {
    const { svc, scoped } = rig(options);
    const result = await svc.bulkUpdate(SYSTEM_PRODUCT_SCOPE, {
      productIds: [productId],
      fields: { scopedStatus: { channelId, languageCode, value: 'active' } },
    });
    expect(result.results[0]).toMatchObject({ status: 'succeeded' });
    expect(scoped).toEqual([productId]);
  });

  it('a governor that cannot answer fails that product (closed, nothing written) and the run goes on', async () => {
    const { svc, scoped, written } = rig({ cells: { [P1]: 'inactive' }, governorFails: true });
    const result = await svc.bulkUpdate(SYSTEM_PRODUCT_SCOPE, {
      productIds: [P1, P2],
      fields: { visibility: 'public', scopedStatus: { channelId: G, languageCode: null, value: 'active' } },
    });
    // The global path's answer for the same failure (`classifyPerProductError`).
    expect(result.results[0]).toEqual({ productId: P1, status: 'failed', reason: 'validation_failed', details: { message: 'governor unavailable' } });
    // P2 is not on G, so its governance is not asked: it is written.
    expect(result.results[1]).toMatchObject({ productId: P2, status: 'succeeded' });
    expect(written).toEqual([P2]);
    expect(scoped).toEqual([P2]);
    expect(result.summary).toEqual({ succeeded: 1, skipped: 0, failed: 1, total: 2 });
  });

  it('the scope write asks again on its own transaction: a cell switched off since the pre-check is refused there', async () => {
    const { svc, scoped, governedAsked, commandEm } = rig({ cells: { [P1]: 'active' }, txCells: { [P1]: 'inactive' } });
    const result = await svc.bulkUpdate(SYSTEM_PRODUCT_SCOPE, {
      productIds: [P1],
      fields: { scopedStatus: { channelId: G, languageCode: null, value: 'active' } },
    });
    expect(result.results).toEqual([refused(P1)]);
    expect(scoped).toEqual([]);
    expect(governedAsked).toEqual([{ channelId: G, em: commandEm }]);
  });

  it.each([
    ['inline', {}],
    ['queued (the worker passes skipBatchLimit)', { skipBatchLimit: true }],
  ])('%s: a Restore of an active product fails the governed-channel member and restores the other', async (_path, opts) => {
    const { svc, restored, governedAsked, commandEm } = rig({
      stored: { [P1]: 'active', [P2]: 'active' },
      archived: { [P1]: true, [P2]: true },
    });
    const result = await svc.bulkUpdate(SYSTEM_PRODUCT_SCOPE, { productIds: [P1, P2], fields: { archived: false } }, undefined, opts);
    expect(result.results).toEqual([refused(P1), { productId: P2, status: 'succeeded', changedFields: ['archivedAt'] }]);
    expect(restored).toEqual([P2]);
    expect(governedAsked.every((a) => a.em === commandEm)).toBe(true);
  });

  it.each([
    ['the product stays off (global status inactive)', { archived: { [P1]: true } }],
    ['the product is not archived (a no-op)', { stored: { [P1]: 'active' as const } }],
    ['the module is off (nothing governed, FR-073)', { stored: { [P1]: 'active' as const }, archived: { [P1]: true }, governing: false }],
  ])('a Restore is not refused when %s', async (_name, options) => {
    const { svc, restored } = rig(options);
    const result = await svc.bulkUpdate(SYSTEM_PRODUCT_SCOPE, { productIds: [P1], fields: { archived: false } });
    expect(result.results[0]).toMatchObject({ status: 'succeeded' });
    expect(restored).toEqual([P1]);
  });
});
