import { describe, expect, it } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import { ERROR_CODES } from '@endora-commerce/contracts';
import type { Command, CommandBus } from '@endora-commerce/platform/commands';
import { HttpError } from '@endora-commerce/platform/http';
import { Product } from '../entities/product.entity.js';
import { CatalogAdminService, type CatalogEventBus } from './catalog-admin.service.js';

/**
 * Spec 202 (FR-059, owner 2026-11-30) — `product.bulk_update.item` is not hookable
 * (`specs/193-admin-form-extensions/` D-300.8, FR-113), so the website rule cannot act when a bulk
 * edit switches a product on. The bulk edit passes `beforeReactivation` in its gate instead, and
 * `updateProductForBulkEdit` asks it on the Command's em, inside the write, exactly when the write
 * switches the product on: global status inactive → active on a product that is not archived.
 * A refusal propagates before the row changes, so the Command rolls back and writes nothing.
 */

const ID = '00000000-0000-4000-8000-0000000000b1';

function rig(stored: { status: 'active' | 'inactive'; archivedAt?: Date | null }) {
  const statements: string[] = [];
  const product = {
    id: ID,
    sku: 'BULK',
    type: 'simple',
    name: 'Bulk',
    description: {},
    visibility: 'public',
    attributeValues: {},
    allowedOrganizationIds: [],
    attributeSetId: null,
    returnable: false,
    archivedAt: null,
    ...stored,
  };
  const em = {
    findOne: async (entity: unknown, where: Record<string, unknown>) => (entity === Product && where.id === ID ? product : null),
    find: async () => [],
    persist: () => undefined,
    flush: async () => undefined,
    // `bumpScopeVersion`: the row's version moved.
    execute: async (sql: string) => {
      statements.push(sql);
      return [{ v: '2' }];
    },
  } as unknown as EntityManager;
  const actions: string[] = [];
  const commandBus = {
    run: async <T>(command: Command<T>) => {
      actions.push(command.action);
      return (await command.run({ em, actor: { actorAdminUserId: null, impersonatedCustomerAccountId: null, kind: 'system' } })).result;
    },
  } as unknown as CommandBus;
  const events = { emit: () => undefined, run: <T>(fn: () => Promise<T>) => fn() } as unknown as CatalogEventBus;
  const service = new CatalogAdminService(() => em, events, undefined, undefined, commandBus);
  const asked: EntityManager[] = [];
  const gate = {
    beforeReactivation: async (txEm: EntityManager) => {
      asked.push(txEm);
    },
  };
  return { service, product, em, asked, gate, actions, statements };
}

describe('CatalogAdminService.updateProductForBulkEdit — beforeReactivation (spec 202 FR-059)', () => {
  it('asks on the Command em when the write switches an inactive product on', async () => {
    const { service, em, asked, gate } = rig({ status: 'inactive' });
    await service.updateProductForBulkEdit(ID, { status: 'active' }, gate);
    expect(asked).toEqual([em]);
  });

  it('a refusal propagates before the status changes', async () => {
    const { service, product } = rig({ status: 'inactive' });
    await expect(
      service.updateProductForBulkEdit(ID, { status: 'active' }, {
        beforeReactivation: async () => {
          throw new Error('refused');
        },
      }),
    ).rejects.toThrow('refused');
    expect(product.status).toBe('inactive');
  });

  it.each([
    ['already active', { status: 'active' as const }, 'active' as const],
    ['set inactive', { status: 'inactive' as const }, 'inactive' as const],
    ['archived (an archived product stays off; its restore asks on its own, restoreProductForBulkEdit)', { status: 'inactive' as const, archivedAt: new Date() }, 'active' as const],
  ])('is not asked when the product is %s', async (_name, stored, requested) => {
    const { service, asked, gate } = rig(stored);
    await service.updateProductForBulkEdit(ID, { status: requested }, gate);
    expect(asked).toEqual([]);
  });

  it('a write without a status is never asked', async () => {
    const { service, asked, gate } = rig({ status: 'inactive' });
    await service.updateProductForBulkEdit(ID, { returnable: true }, gate);
    expect(asked).toEqual([]);
  });
});

/**
 * The bulk edit's Restore (FR-113): `product.bulk_update.restore`, not the hookable `product.restore`,
 * asks `beforeReactivation` on the Command's em when the restore switches the product on — archived,
 * global status active — before `archivedAt` is cleared.
 */
describe('CatalogAdminService.restoreProductForBulkEdit — its own action, and beforeReactivation (spec 202 FR-059)', () => {
  it('runs product.bulk_update.restore and asks on the Command em when an active product is restored', async () => {
    const { service, em, asked, gate, actions, product } = rig({ status: 'active', archivedAt: new Date() });
    const { changed } = await service.restoreProductForBulkEdit(ID, gate);
    expect(changed).toBe(true);
    expect(actions).toEqual(['product.bulk_update.restore']);
    expect(asked).toEqual([em]);
    expect(product.archivedAt).toBeNull();
  });

  it('a refusal propagates before archivedAt is cleared', async () => {
    const archivedAt = new Date();
    const { service, product } = rig({ status: 'active', archivedAt });
    await expect(
      service.restoreProductForBulkEdit(ID, {
        beforeReactivation: async () => {
          throw new Error('refused');
        },
      }),
    ).rejects.toThrow('refused');
    expect(product.archivedAt).toBe(archivedAt);
  });

  it.each([
    ['inactive (it stays off)', { status: 'inactive' as const, archivedAt: new Date() }],
    ['not archived (a no-op)', { status: 'active' as const }],
  ])('is not asked when the product is %s', async (_name, stored) => {
    const { service, asked, gate } = rig(stored);
    await service.restoreProductForBulkEdit(ID, gate);
    expect(asked).toEqual([]);
  });

  it('the single Restore stays the hookable product.restore and asks nothing', async () => {
    const { service, actions } = rig({ status: 'active', archivedAt: new Date() });
    await service.restoreProduct(ID);
    expect(actions).toEqual(['product.restore']);
  });
});

/**
 * Spec 202 (FR-033, TM-1) — `beforeWrite`: the bulk edit's per-product visibility check, asked on
 * the write's own em, inside its transaction, before anything of the row changes and before any
 * other refusal, so a product hidden since its chunk's read answers exactly as a missing one.
 */
describe('ProductUpdateGate.beforeWrite — asked inside each bulk product write (spec 202 FR-033)', () => {
  const notFound = () => new HttpError(404, ERROR_CODES.PRODUCT_NOT_FOUND, 'Product not found.');
  const refusing = (order: string[]) => ({
    beforeWrite: async () => {
      order.push('beforeWrite');
      throw notFound();
    },
    beforeReactivation: async () => {
      order.push('beforeReactivation');
    },
  });

  it('the item write asks it on the Command em, before the reactivation check', async () => {
    const { service, em } = rig({ status: 'inactive' });
    const order: string[] = [];
    const ems: EntityManager[] = [];
    await service.updateProductForBulkEdit(ID, { status: 'active' }, {
      beforeWrite: async (txEm) => {
        ems.push(txEm);
        order.push('beforeWrite');
      },
      beforeReactivation: async () => {
        order.push('beforeReactivation');
      },
    });
    expect(ems).toEqual([em]);
    expect(order).toEqual(['beforeWrite', 'beforeReactivation']);
  });

  it('an item-write refusal propagates before the row, the editor version or any validation is touched', async () => {
    const { service, product, statements } = rig({ status: 'inactive' });
    const order: string[] = [];
    // An unknown attribute set would answer 400 `unknown_attribute_set`; the refusal answers first.
    await expect(
      service.updateProductForBulkEdit(ID, { status: 'active', attributeSetId: '00000000-0000-4000-8000-00000000dead' }, refusing(order)),
    ).rejects.toMatchObject({ statusCode: 404, code: ERROR_CODES.PRODUCT_NOT_FOUND });
    expect(order).toEqual(['beforeWrite']);
    expect(product.status).toBe('inactive');
    // `bumpScopeVersion` and the attribute-set read are statements: none ran.
    expect(statements).toEqual([]);
  });

  it('the archive keeps its hookable product.archive action and asks it on the Command em', async () => {
    const { service, em, actions, product } = rig({ status: 'active' });
    const ems: EntityManager[] = [];
    const { changed } = await service.archiveProduct(ID, undefined, { beforeWrite: async (txEm) => void ems.push(txEm) });
    expect(changed).toBe(true);
    expect(actions).toEqual(['product.archive']);
    expect(ems).toEqual([em]);
    expect(product.archivedAt).not.toBeNull();
  });

  it('an archive refusal comes before the no-op check: a hidden, already archived product is not found', async () => {
    const archivedAt = new Date();
    const { service, product } = rig({ status: 'active', archivedAt });
    await expect(service.archiveProduct(ID, undefined, refusing([]))).rejects.toMatchObject({ code: ERROR_CODES.PRODUCT_NOT_FOUND });
    expect(product.archivedAt).toBe(archivedAt);
  });

  it('the bulk restore asks it before the reactivation check, and before the no-op check', async () => {
    const order: string[] = [];
    const archived = rig({ status: 'active', archivedAt: new Date() });
    await expect(archived.service.restoreProductForBulkEdit(ID, refusing(order))).rejects.toMatchObject({ code: ERROR_CODES.PRODUCT_NOT_FOUND });
    expect(order).toEqual(['beforeWrite']);
    expect(archived.product.archivedAt).not.toBeNull();
    // Not archived: the restore would be a no-op, but a hidden product is still not found.
    const live = rig({ status: 'active' });
    await expect(live.service.restoreProductForBulkEdit(ID, refusing([]))).rejects.toMatchObject({ code: ERROR_CODES.PRODUCT_NOT_FOUND });
  });

  it('isProductHidden runs on the em it is given (the write\'s transaction), not a fresh one', async () => {
    const fresh: string[] = [];
    const tx: string[] = [];
    const freshEm = { execute: async (sql: string) => (fresh.push(sql), []) } as unknown as EntityManager;
    const txEm = { execute: async (sql: string) => (tx.push(sql), [{ id: ID }]) } as unknown as EntityManager;
    const visibility = { productPredicate: () => ({ kind: 'deny' as const }) };
    const service = new CatalogAdminService(
      () => freshEm,
      { emit: () => undefined, run: <T>(fn: () => Promise<T>) => fn() } as unknown as CatalogEventBus,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      visibility as never,
    );
    const restricted = { kind: 'restricted', roleId: 'r', category: { id: 'c', name: 'C' }, conditions: [] } as const;
    expect(await service.isProductHidden(restricted as never, ID, txEm)).toBe(true);
    expect(tx).toHaveLength(1);
    expect(fresh).toEqual([]);
    expect(await service.isProductHidden(restricted as never, ID)).toBe(false);
    expect(fresh).toHaveLength(1);
  });
});
