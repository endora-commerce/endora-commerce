import { describe, expect, it } from 'vitest';
import type { CatalogCategoryReadPort, CatalogProductReadPort } from '@endora-commerce/contracts';
import { inventoryPromptTools } from './prompt-tools.js';

/**
 * The assistant's inventory tools ask for the codes the inventory screens and
 * their routes ask for: an operator who may not change stock by hand may not
 * have the assistant change it either, and one who may does not also need a
 * catalogue code.
 */
describe('inventory prompt tools — required permissions', () => {
  const tools = inventoryPromptTools({
    emFactory: () => {
      throw new Error('not read by this test');
    },
    catalogProducts: {} as CatalogProductReadPort,
    catalogCategories: {} as CatalogCategoryReadPort,
    commandBus: {
      run: async () => {
        throw new Error('not written by this test');
      },
    },
  });
  const permissionOf = (id: string): string | undefined =>
    tools.find((tool) => tool.id === id)?.requiredPermission;

  it('setting a stock level requires inventory:write', () => {
    expect(permissionOf('inventory.set_stock_level')).toBe('inventory:write');
  });

  it('searching warehouses requires inventory:read', () => {
    expect(permissionOf('inventory.search_warehouses')).toBe('inventory:read');
  });
});

describe('inventory prompt tools — a product that counts stock per variant (issue #3558)', () => {
  const PRODUCT = '00000000-0000-4000-8000-0000000000a1';
  const tools = inventoryPromptTools({
    emFactory: () => ({ execute: async () => [{ product_id: PRODUCT }] }) as never,
    catalogProducts: { findById: async () => ({ id: PRODUCT, sku: 'SHIRT', name: 'Shirt' }) } as unknown as CatalogProductReadPort,
    catalogCategories: {} as CatalogCategoryReadPort,
    commandBus: {
      run: async () => {
        throw new Error('no quantity may be written');
      },
    },
  });
  const tool = tools.find((entry) => entry.id === 'inventory.set_stock_level')!;
  const params = { productId: PRODUCT, warehouseId: '00000000-0000-4000-8000-0000000000b1', quantity: 4 };

  it.each(['preview', 'execute'] as const)('refuses a quantity for the product itself, which would not count (%s)', async (step) => {
    const run = tool[step] as unknown as (params: unknown, ctx: unknown) => Promise<unknown>;
    await expect(run(params, { adminUserId: 'admin' })).rejects.toMatchObject({ code: 'VALIDATION_FAILED', statusCode: 422 });
  });
});
