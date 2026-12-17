import { describe, expect, it, vi } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import { ERROR_CODES } from '@endora-commerce/contracts';
import type { CommandContext } from '@endora-commerce/platform/commands';
import { Category } from '../entities/category.entity.js';
import { CatalogCategoryCommandService } from '../services/catalog-category-command-port.js';
import type { CategoryAdminService } from '../services/category-admin.service.js';
import { withCallerOptions } from './caller-options.js';
import {
  makeCreateCategoryCommand,
  makeDeleteCategoryCommand,
  makeSetCategoryInventoryThresholdsCommand,
  makeUpdateCategoryCommand,
} from './category.commands.js';

/**
 * `specs/186-aggregate-ports/` US8 (issue #1826) — the pieces of the Category
 * aggregate's Commands and port that need no database: the threshold Command's
 * "nothing changed, nothing recorded" (research R-20.3), the copy a custom-field
 * merge is handed, and the port's call-level refusals, raised before the runner
 * is reached. The writes themselves are `[PG]`:
 * `backend/test/contract/catalog/catalog-category-command-port.test.ts`.
 */

const ID = '00000000-0000-4000-8000-0000000c0001';

function categoryRow(overrides: Partial<Category> = {}): Category {
  return Object.assign(new Category(), {
    id: ID,
    parentCategoryId: null,
    name: { en: 'Bolts' },
    slug: 'bolts',
    sortOrder: 0,
    isActive: true,
    customFieldValues: { note: 'kept' },
    inventoryThresholdHigh: 10,
    inventoryThresholdMedium: null,
    inventoryThresholdLow: 1,
    deletedAt: null,
    ...overrides,
  });
}

function contextFor(row: Category): { ctx: CommandContext; flush: ReturnType<typeof vi.fn> } {
  const flush = vi.fn(async () => undefined);
  const em = { findOne: vi.fn(async () => row), count: vi.fn(async () => 0), flush } as unknown as EntityManager;
  return {
    ctx: { em, actor: { actorAdminUserId: null, impersonatedCustomerAccountId: null, kind: 'system' } },
    flush,
  };
}

describe('category.inventory_thresholds.set', () => {
  it('records the three columns before and after', async () => {
    const row = categoryRow();
    const { ctx, flush } = contextFor(row);
    const outcome = await makeSetCategoryInventoryThresholdsCommand({ categoryId: ID, patch: { high: 20, medium: 5 } }).run(ctx);
    expect(outcome.skipAudit).toBeUndefined();
    expect(outcome.before).toEqual({ inventoryThresholdHigh: 10, inventoryThresholdMedium: null, inventoryThresholdLow: 1 });
    expect(outcome.after).toEqual({ inventoryThresholdHigh: 20, inventoryThresholdMedium: 5, inventoryThresholdLow: 1 });
    expect(flush).toHaveBeenCalledOnce();
  });

  it('writes and records nothing for a patch that changes nothing', async () => {
    const row = categoryRow();
    const { ctx, flush } = contextFor(row);
    const command = withCallerOptions(
      makeSetCategoryInventoryThresholdsCommand({ categoryId: ID, patch: { high: 10, medium: null } }),
      { source: 'inventory' },
    );
    const outcome = await command.run(ctx);
    expect(outcome.skipAudit).toBe(true);
    expect(outcome.after).toBeUndefined();
    expect(flush).not.toHaveBeenCalled();
  });

  it('refuses a malformed id 404 before reading', async () => {
    const { ctx } = contextFor(categoryRow());
    await expect(
      makeSetCategoryInventoryThresholdsCommand({ categoryId: 'nope', patch: { high: 1 } }).run(ctx),
    ).rejects.toMatchObject({ statusCode: 404, code: ERROR_CODES.NOT_FOUND });
  });
});

describe('category.update — the custom-field merge', () => {
  it('hands the merge a copy of the stored bag and stores its answer', async () => {
    const row = categoryRow();
    const stored = row.customFieldValues;
    const { ctx } = contextFor(row);
    const merge = vi.fn(async (current: Record<string, unknown>) => {
      current['note'] = 'mutated in place';
      return { ...current, extra: 1 };
    });
    await makeUpdateCategoryCommand(
      { linkableAssets: () => ({}) as never },
      { categoryId: ID, patch: {}, customFields: merge },
    ).run(ctx);
    expect(stored).toEqual({ note: 'kept' });
    expect(row.customFieldValues).toEqual({ note: 'mutated in place', extra: 1 });
  });

  it('takes the category-tree lock before it reads anything when it moves a category under a parent (issue #1999)', async () => {
    const calls: string[] = [];
    const parent = categoryRow({ id: '00000000-0000-4000-8000-0000000c0002' });
    const em = {
      execute: vi.fn(async (sql: string, params: unknown[]) => {
        calls.push(`execute ${sql} ${JSON.stringify(params)}`);
        return [];
      }),
      findOne: vi.fn(async (_entity: unknown, where: { id: string }) => {
        calls.push(`findOne ${where.id}`);
        return where.id === ID ? categoryRow() : parent;
      }),
      count: vi.fn(async () => 1),
      flush: vi.fn(async () => undefined),
    } as unknown as EntityManager;
    const ctx: CommandContext = { em, actor: { actorAdminUserId: null, impersonatedCustomerAccountId: null, kind: 'system' } };
    await makeUpdateCategoryCommand(
      { linkableAssets: () => ({}) as never },
      { categoryId: ID, patch: { parentCategoryId: parent.id } },
    ).run(ctx);
    expect(calls[0]).toBe('execute select pg_advisory_xact_lock(hashtextextended(?, 0)) ["catalog.category-tree"]');
    expect(calls.filter((c) => c.startsWith('execute'))).toHaveLength(1);

    // A write that does not move the category under a parent takes no lock.
    calls.length = 0;
    for (const patch of [{ sortOrder: 2 }, { parentCategoryId: null }]) {
      await makeUpdateCategoryCommand({ linkableAssets: () => ({}) as never }, { categoryId: ID, patch }).run(ctx);
    }
    expect(calls.filter((c) => c.startsWith('execute'))).toEqual([]);
  });

  it('announces category.updated.v1 for the subtree re-index and the navigation flush', () => {
    const command = makeUpdateCategoryCommand({ linkableAssets: () => ({}) as never }, { categoryId: ID, patch: {} });
    expect(command.event?.(categoryRow())).toMatchObject({
      eventName: 'category.updated.v1',
      payload: { categoryId: ID },
    });
  });
});

describe('category.create — the default-channel bind and the event (issues #1970, #1971)', () => {
  function createContext(): { ctx: CommandContext; calls: string[] } {
    const calls: string[] = [];
    const em = {
      create: vi.fn((_entity: unknown, data: Partial<Category>) => Object.assign(new Category(), data)),
      flush: vi.fn(async () => {
        calls.push('flush');
      }),
    } as unknown as EntityManager;
    return {
      ctx: { em, actor: { actorAdminUserId: 'admin-1', impersonatedCustomerAccountId: null, kind: 'admin' } },
      calls,
    };
  }

  it('binds the new category to the default channel on the Command’s own manager, after the row is written', async () => {
    const { ctx, calls } = createContext();
    const bindToDefaultIfEmpty = vi.fn(async () => {
      calls.push('bind');
      return { changed: true };
    });
    const command = makeCreateCategoryCommand(
      { mergeCustomFields: async (current) => current, salesChannelMembership: { bindToDefaultIfEmpty } },
      { name: { en: 'Bolts' }, slug: 'bolts' },
    );
    const outcome = await command.run(ctx);
    expect(bindToDefaultIfEmpty).toHaveBeenCalledWith('category', outcome.result.id, {
      em: ctx.em,
      actorAdminUserId: 'admin-1',
    });
    expect(calls).toEqual(['flush', 'bind']);
  });

  it('fails the create when the bind fails, so the transaction rolls back', async () => {
    const { ctx } = createContext();
    const command = makeCreateCategoryCommand(
      {
        mergeCustomFields: async (current) => current,
        salesChannelMembership: {
          bindToDefaultIfEmpty: async () => {
            throw new Error('bind refused');
          },
        },
      },
      { name: { en: 'Bolts' }, slug: 'bolts' },
    );
    await expect(command.run(ctx)).rejects.toThrow('bind refused');
  });

  it('announces category.created.v1 for the navigation flush', () => {
    const command = makeCreateCategoryCommand(
      { mergeCustomFields: async (current) => current },
      { name: { en: 'Bolts' }, slug: 'bolts' },
    );
    expect(command.event?.(categoryRow())).toMatchObject({
      eventName: 'category.created.v1',
      payload: { categoryId: ID },
    });
  });
});

describe('category.delete — the event (issue #1971)', () => {
  it('announces category.deleted.v1 for the navigation flush and the re-index of its products', () => {
    const command = makeDeleteCategoryCommand({ categoryId: ID });
    expect(command.event?.(categoryRow())).toMatchObject({
      eventName: 'category.deleted.v1',
      payload: { categoryId: ID },
    });
  });
});

describe('catalogCategoryCommandPort — call-level refusals', () => {
  const service = {
    create: vi.fn(),
    update: vi.fn(),
    softDelete: vi.fn(),
    setCustomFieldValues: vi.fn(),
    setInventoryThresholds: vi.fn(),
  };
  const port = new CatalogCategoryCommandService(() => service as unknown as CategoryAdminService);

  it('refuses a malformed source 422 before the runner is reached', async () => {
    await expect(port.delete(ID, { source: 'Not A Code' })).rejects.toMatchObject({
      statusCode: 422,
      code: ERROR_CODES.VALIDATION_FAILED,
    });
    await expect(port.move(ID, { parentId: null }, { source: '' })).rejects.toMatchObject({ statusCode: 422 });
    expect(service.softDelete).not.toHaveBeenCalled();
    expect(service.update).not.toHaveBeenCalled();
  });

  it('refuses an input outside the admin schema 422 with a field error', async () => {
    await expect(port.update(ID, { slug: 'Not Kebab' })).rejects.toMatchObject({
      statusCode: 422,
      code: ERROR_CODES.VALIDATION_FAILED,
      details: [expect.objectContaining({ path: 'slug' })],
    });
    await expect(port.move(ID, { parentId: null, position: 1.5 })).rejects.toMatchObject({ statusCode: 422 });
    await expect(port.setInventoryThresholds(ID, { high: 'x' } as never)).rejects.toMatchObject({ statusCode: 422 });
    expect(service.update).not.toHaveBeenCalled();
    expect(service.setInventoryThresholds).not.toHaveBeenCalled();
  });

  it('refuses a malformed expectedVersion 422, as the Product port does, and otherwise ignores it (issue #1999)', async () => {
    for (const expectedVersion of [-1, 1.5, Number.NaN, '3' as never]) {
      await expect(port.update(ID, { sortOrder: 1 }, { expectedVersion })).rejects.toMatchObject({
        statusCode: 422,
        code: ERROR_CODES.VALIDATION_FAILED,
        details: [{ path: 'expectedVersion', issue: 'invalid_type' }],
      });
      await expect(port.delete(ID, { expectedVersion })).rejects.toMatchObject({ statusCode: 422 });
    }
    expect(service.update).not.toHaveBeenCalled();
    expect(service.softDelete).not.toHaveBeenCalled();

    service.update.mockResolvedValue(categoryRow());
    await port.update(ID, { sortOrder: 1 }, { expectedVersion: 0 });
    await port.update(ID, { sortOrder: 1 }, { expectedVersion: 99 });
    expect(service.update).toHaveBeenLastCalledWith(ID, { sortOrder: 1 }, { source: undefined, extensions: undefined });
  });

  it('treats an undefined custom-field value in update as an absent key, not a clear (issue #1999)', async () => {
    service.update.mockResolvedValue(categoryRow());
    await port.update(ID, { customFieldValues: { note: undefined, other: 'kept', cleared: null } });
    expect(service.update).toHaveBeenLastCalledWith(
      ID,
      { customFieldValues: { other: 'kept', cleared: null } },
      { source: undefined, extensions: undefined },
    );
    // `toHaveBeenLastCalledWith` does not tell an `undefined` value from an absent key.
    expect(Object.keys(service.update.mock.lastCall![1].customFieldValues)).toEqual(['other', 'cleared']);
  });

  it('creates a root category for a parentCategoryId given as undefined (issue #1999)', async () => {
    service.create.mockResolvedValue(categoryRow());
    await port.create({ name: { en: 'Bolts' }, slug: 'bolts', parentCategoryId: undefined });
    expect(service.create).toHaveBeenLastCalledWith(
      { name: { en: 'Bolts' }, slug: 'bolts' },
      { source: undefined, extensions: undefined },
    );
    expect(Object.keys(service.create.mock.lastCall![0])).not.toContain('parentCategoryId');
  });

  it('sets thresholds as before the port: unknown keys ignored, integer strings accepted, a non-integer refused (issue #1999)', async () => {
    service.setInventoryThresholds.mockResolvedValue(categoryRow());
    await port.setInventoryThresholds(ID, { high: 20, lowStock: 3 } as never);
    expect(service.setInventoryThresholds).toHaveBeenLastCalledWith(ID, { high: 20 }, { source: undefined, extensions: undefined });
    await port.setInventoryThresholds(ID, { high: '5', medium: ' 7 ', low: null } as never);
    expect(service.setInventoryThresholds).toHaveBeenLastCalledWith(
      ID,
      { high: 5, medium: 7, low: null },
      { source: undefined, extensions: undefined },
    );
    service.setInventoryThresholds.mockClear();
    for (const high of [1.5, '1.5', 'x', '', true]) {
      await expect(port.setInventoryThresholds(ID, { high } as never)).rejects.toMatchObject({
        statusCode: 422,
        code: ERROR_CODES.VALIDATION_FAILED,
      });
    }
    expect(service.setInventoryThresholds).not.toHaveBeenCalled();
  });

  it('moves as an update of the parent, the sort order only when given', async () => {
    service.update.mockResolvedValue(categoryRow());
    await port.move(ID, { parentId: null }, { source: 'pim' });
    expect(service.update).toHaveBeenLastCalledWith(ID, { parentCategoryId: null }, { source: 'pim', extensions: undefined });
    await port.move(ID, { parentId: ID, position: 3 });
    expect(service.update).toHaveBeenLastCalledWith(
      ID,
      { parentCategoryId: ID, sortOrder: 3 },
      { source: undefined, extensions: undefined },
    );
  });
});
