import { describe, expect, it } from 'vitest';
import type { AdminProductVisibilityPort, AdminProductVisibilityScope } from '@endora-commerce/contracts';
import { createQuoteLineVisibility } from './admin-product-visibility.js';

/**
 * Spec 202 T084 (research R-23 decision 2) — the `quote_requests` shell over
 * `adminProductVisibilityPort`: the owner's absence and the system scope (no administrator) never
 * reach the port; a restricted operator's lines go to the port's one raise site.
 */
const ADMIN_ID = '00000000-0000-4000-8000-0000000000a9';
const ADMIN = { kind: 'admin', adminUserId: ADMIN_ID } as const;
const P = '0e8a3b2c-1111-4222-8333-abcdefabcdef';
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

describe('quote_requests — the admin product visibility shell (spec 202 T084)', () => {
  it('module absent: never resolves the port', async () => {
    const shell = createQuoteLineVisibility({ isPresent: () => false, port: untouchable });
    await expect(shell.assertLinesInCategory(ADMIN, LINES)).resolves.toBeUndefined();
  });

  it('the named system scope — never "unrestricted" by default, and never asks the port', async () => {
    const shell = createQuoteLineVisibility({ isPresent: () => true, port: untouchable });
    await expect(shell.assertLinesInCategory({ kind: 'system' }, LINES)).resolves.toBeUndefined();
  });

  it('security review 3a — an administrator without an id is refused, never read as the system scope', async () => {
    const shell = createQuoteLineVisibility({ isPresent: () => true, port: untouchable });
    const nameless = { kind: 'admin', adminUserId: null } as unknown as typeof ADMIN;
    await expect(shell.assertLinesInCategory(nameless, LINES)).rejects.toThrow(/administrator id/);
  });

  it('a restricted operator: the port judges the lines, and its refusal is not caught', async () => {
    const refusal = new Error('PRODUCT_NOT_IN_VISIBILITY_CATEGORY');
    const asked: unknown[] = [];
    const port = {
      resolveScope: async () => RESTRICTED,
      assertLinesInCategory: async (scope: AdminProductVisibilityScope, lines: unknown) => {
        asked.push({ scope, lines });
        throw refusal;
      },
    } as unknown as AdminProductVisibilityPort;
    const shell = createQuoteLineVisibility({ isPresent: () => true, port: () => port });
    await expect(shell.assertLinesInCategory(ADMIN, LINES)).rejects.toBe(refusal);
    expect(asked).toEqual([{ scope: RESTRICTED, lines: LINES }]);
  });
});

/**
 * Spec 202 T085b (FR-043, M7, OQ-12) — the admin quote line marker through the same shell: the
 * live `checkLines` for a restricted operator, nothing asked of the port otherwise.
 */
describe('quote_requests — the no-fixed-price marker of an admin quote line (spec 202 T085b)', () => {
  const LINE_REFS = [
    { productId: P, variantId: null },
    { productId: P, variantId: '0e8a3b2c-4444-4222-8333-abcdefabcdef' },
  ];

  it('module absent, the system scope, or an unrestricted operator: no line is marked and the port is not asked', async () => {
    const absent = createQuoteLineVisibility({ isPresent: () => false, port: untouchable });
    expect(await absent.noFixedPriceLines(ADMIN, LINE_REFS)).toEqual([false, false]);
    const present = createQuoteLineVisibility({ isPresent: () => true, port: untouchable });
    expect(await present.noFixedPriceLines({ kind: 'system' }, LINE_REFS)).toEqual([false, false]);
    const port = {
      resolveScope: async () => ({ kind: 'unrestricted', roleId: 'r', reason: 'unmapped' }),
      checkLines: async () => {
        throw new Error('checkLines was asked for an unrestricted operator');
      },
    } as unknown as AdminProductVisibilityPort;
    const unrestricted = createQuoteLineVisibility({ isPresent: () => true, port: () => port });
    expect(await unrestricted.noFixedPriceLines(ADMIN, LINE_REFS)).toEqual([false, false]);
  });

  it('a restricted operator: the live check, one entry per line in order, each on its own variant', async () => {
    const asked: unknown[] = [];
    const port = {
      resolveScope: async () => RESTRICTED,
      checkLines: async (scope: AdminProductVisibilityScope, lines: unknown) => {
        asked.push({ scope, lines });
        return [
          { visible: true, noFixedPrice: false },
          { visible: true, noFixedPrice: true },
        ];
      },
    } as unknown as AdminProductVisibilityPort;
    const shell = createQuoteLineVisibility({ isPresent: () => true, port: () => port });
    expect(await shell.noFixedPriceLines(ADMIN, LINE_REFS)).toEqual([false, true]);
    expect(asked).toEqual([{ scope: RESTRICTED, lines: LINE_REFS }]);
  });

  it('no lines: no scope is read', async () => {
    const shell = createQuoteLineVisibility({ isPresent: () => true, port: untouchable });
    expect(await shell.noFixedPriceLines(ADMIN, [])).toEqual([]);
  });

  it('present and failing, the failure is not caught (TM-3 (4))', async () => {
    const failure = new Error('scope unreadable');
    const port = { resolveScope: async () => Promise.reject(failure) } as unknown as AdminProductVisibilityPort;
    const shell = createQuoteLineVisibility({ isPresent: () => true, port: () => port });
    await expect(shell.noFixedPriceLines(ADMIN, LINE_REFS)).rejects.toBe(failure);
  });
});

/**
 * `specs/208-quote-line-editing/` T039/T040 (R-7 *Visibility*; FR-007, FR-009, FR-010; Q-13, S2) —
 * which lines of the line catalogue the requesting administrator may see: the live `checkLines`,
 * the same primitive the write side's refusal is built on, so a line the catalogue shows neutral
 * is exactly a line a create would refuse.
 */
describe('quote_requests — the visible lines of the line catalogue (spec 208 T040)', () => {
  const V = '0E8A3B2C-4444-4222-8333-ABCDEFABCDEF';
  const LINE_REFS = [
    { productId: P.toUpperCase(), variantId: null },
    { productId: P, variantId: V },
  ];

  it('module absent: every line is visible and the port is never resolved', async () => {
    const shell = createQuoteLineVisibility({ isPresent: () => false, port: untouchable });
    expect(await shell.visibleLines(ADMIN, LINE_REFS)).toEqual([true, true]);
  });

  it('an unrestricted operator: every line is visible and checkLines is never asked', async () => {
    const port = {
      resolveScope: async () => ({ kind: 'unrestricted', roleId: 'r', reason: 'unmapped' }),
      checkLines: async () => {
        throw new Error('checkLines was asked for an unrestricted operator');
      },
    } as unknown as AdminProductVisibilityPort;
    const shell = createQuoteLineVisibility({ isPresent: () => true, port: () => port });
    expect(await shell.visibleLines(ADMIN, LINE_REFS)).toEqual([true, true]);
  });

  it('a restricted operator: the port’s `visible` per line, in order, ids in lower case, the scope read once', async () => {
    const asked: unknown[] = [];
    let scopes = 0;
    const port = {
      resolveScope: async (adminUserId: string) => {
        scopes += 1;
        expect(adminUserId).toBe(ADMIN_ID);
        return RESTRICTED;
      },
      checkLines: async (scope: AdminProductVisibilityScope, lines: unknown) => {
        asked.push({ scope, lines });
        return [
          { visible: false, noFixedPrice: false },
          { visible: true, noFixedPrice: true },
        ];
      },
    } as unknown as AdminProductVisibilityPort;
    const shell = createQuoteLineVisibility({ isPresent: () => true, port: () => port });
    expect(await shell.visibleLines(ADMIN, LINE_REFS)).toEqual([false, true]);
    expect(scopes).toBe(1);
    expect(asked).toEqual([
      {
        scope: RESTRICTED,
        lines: [
          { productId: P, variantId: null },
          { productId: P, variantId: V.toLowerCase() },
        ],
      },
    ]);
  });

  it('a `no_category` operator: the port answers, and nothing is visible', async () => {
    const port = {
      resolveScope: async () => ({ kind: 'no_category', roleId: 'r' }),
      checkLines: async (_scope: unknown, lines: readonly unknown[]) => lines.map(() => ({ visible: false, noFixedPrice: false })),
    } as unknown as AdminProductVisibilityPort;
    const shell = createQuoteLineVisibility({ isPresent: () => true, port: () => port });
    expect(await shell.visibleLines(ADMIN, LINE_REFS)).toEqual([false, false]);
  });

  it('an administrator without an id throws — never read as the system scope', async () => {
    const shell = createQuoteLineVisibility({ isPresent: () => true, port: untouchable });
    const nameless = { kind: 'admin', adminUserId: '' } as unknown as typeof ADMIN;
    await expect(shell.visibleLines(nameless, LINE_REFS)).rejects.toThrow(/administrator id/);
  });

  it('no lines: no scope is read', async () => {
    const shell = createQuoteLineVisibility({ isPresent: () => true, port: untouchable });
    expect(await shell.visibleLines(ADMIN, [])).toEqual([]);
  });

  it('present and failing, the failure is not caught (TM-3 (4))', async () => {
    const failure = new Error('scope unreadable');
    const port = { resolveScope: async () => Promise.reject(failure) } as unknown as AdminProductVisibilityPort;
    const shell = createQuoteLineVisibility({ isPresent: () => true, port: () => port });
    await expect(shell.visibleLines(ADMIN, LINE_REFS)).rejects.toBe(failure);
  });
});
