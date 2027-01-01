import { describe, expect, it } from 'vitest';
import type { AdminProductVisibilityPort, AdminProductVisibilityScope } from '@endora-commerce/contracts';
import { createQuickOrderProductVisibility } from './admin-product-visibility.js';

/**
 * Spec `product-visibility-rules` FR-104 (D19, research R-26 decision 2) — the `quick_order` shell
 * over `adminProductVisibilityPort`: the owner's absence and the named system scope never reach the
 * port; an administrator's lines and ids go to the port with the scope read for that administrator,
 * and a failure is never caught (TM-3 (4)).
 */
const ADMIN_ID = '00000000-0000-4000-8000-0000000000a9';
const ADMIN = { kind: 'admin', adminUserId: ADMIN_ID } as const;
const P = '0e8a3b2c-1111-4222-8333-abcdefabcdef';
const V = '0e8a3b2c-1111-4222-8333-abcdefabcde0';
const LINES = [{ productId: P, variantId: null, path: 'items.0' }];
const RESTRICTED: AdminProductVisibilityScope = {
  kind: 'restricted',
  roleId: '00000000-0000-4000-8000-0000000000a1',
  category: { id: '00000000-0000-4000-8000-0000000000c1', name: 'Wholesale' },
  conditions: [{ currencyCode: 'PLN', threshold: 'gt_zero', generation: 1 }],
};
const untouchable = (): AdminProductVisibilityPort => {
  throw new Error('the port was resolved');
};

describe('quick_order — the admin product visibility shell (FR-104)', () => {
  it('module absent: never resolves the port; the lines pass and every id is kept', async () => {
    const shell = createQuickOrderProductVisibility({ isPresent: () => false, port: untouchable });
    await expect(shell.assertLinesInCategory(ADMIN, LINES)).resolves.toBeUndefined();
    const visible = await shell.filterVisible(ADMIN, { productIds: [P], variantIds: [V] });
    expect([...visible.productIds]).toEqual([P]);
    expect([...visible.variantIds]).toEqual([V]);
  });

  it('the named system scope never asks the port', async () => {
    const shell = createQuickOrderProductVisibility({ isPresent: () => true, port: untouchable });
    await expect(shell.assertLinesInCategory({ kind: 'system' }, LINES)).resolves.toBeUndefined();
    const visible = await shell.filterVisible({ kind: 'system' }, { productIds: [P] });
    expect([...visible.productIds]).toEqual([P]);
  });

  it('security review 3a — an administrator without an id is refused, never read as the system scope', async () => {
    const shell = createQuickOrderProductVisibility({ isPresent: () => true, port: untouchable });
    const nameless = { kind: 'admin', adminUserId: '' } as const;
    await expect(shell.assertLinesInCategory(nameless, LINES)).rejects.toThrow(/administrator id/);
    await expect(shell.filterVisible(nameless, { productIds: [P] })).rejects.toThrow(/administrator id/);
  });

  it('a restricted administrator: the port judges the lines, and its refusal is not caught', async () => {
    const refusal = new Error('PRODUCT_NOT_IN_VISIBILITY_CATEGORY');
    const asked: unknown[] = [];
    const port = {
      resolveScope: async (id: string) => {
        asked.push({ resolveScope: id });
        return RESTRICTED;
      },
      assertLinesInCategory: async (scope: AdminProductVisibilityScope, lines: unknown) => {
        asked.push({ scope, lines });
        throw refusal;
      },
    } as unknown as AdminProductVisibilityPort;
    const shell = createQuickOrderProductVisibility({ isPresent: () => true, port: () => port });
    await expect(shell.assertLinesInCategory(ADMIN, LINES)).rejects.toBe(refusal);
    expect(asked).toEqual([{ resolveScope: ADMIN_ID }, { scope: RESTRICTED, lines: LINES }]);
  });

  it('a restricted administrator: filterVisible answers the port’s sets for that administrator’s scope', async () => {
    const asked: unknown[] = [];
    const port = {
      resolveScope: async () => RESTRICTED,
      filterVisible: async (scope: AdminProductVisibilityScope, ids: unknown) => {
        asked.push({ scope, ids });
        return { productIds: new Set<string>(), variantIds: new Set([V]) };
      },
    } as unknown as AdminProductVisibilityPort;
    const shell = createQuickOrderProductVisibility({ isPresent: () => true, port: () => port });
    const visible = await shell.filterVisible(ADMIN, { productIds: [P], variantIds: [V] });
    expect([...visible.productIds]).toEqual([]);
    expect([...visible.variantIds]).toEqual([V]);
    expect(asked).toEqual([{ scope: RESTRICTED, ids: { productIds: [P], variantIds: [V] } }]);
  });

  it('TM-3 (4): a scope that cannot be read rejects — never an unfiltered answer', async () => {
    const port = {
      resolveScope: async () => {
        throw new Error('scope unreadable');
      },
    } as unknown as AdminProductVisibilityPort;
    const shell = createQuickOrderProductVisibility({ isPresent: () => true, port: () => port });
    await expect(shell.assertLinesInCategory(ADMIN, LINES)).rejects.toThrow('scope unreadable');
    await expect(shell.filterVisible(ADMIN, { productIds: [P] })).rejects.toThrow('scope unreadable');
  });
});
