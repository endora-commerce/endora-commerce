import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { QUOTE_REQUEST_LINE_ITEMS_MAX } from '@endora-commerce/contracts';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { SEED_PRODUCT_101_ID } from '../../helpers/seed-catalog.js';
import { TEST_CUSTOMER_ID, TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';
import { tapStatements } from '../../helpers/statement-tap.js';

/**
 * Issue #943 — a quote's reference prices are resolved with one pricing context for the whole
 * quote. The measurement on master found about 15 statements per 100 lines, because the context
 * was resolved again for every chunk of 100. What may still grow with the lines is the product
 * read, one bounded statement per 100 lines.
 */
describe('quote_requests — reference prices of a large quote (issue #943)', () => {
  let h: BackendServerHandle;

  beforeAll(async () => {
    h = await setupBackendServer();
  });

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  /**
   * The statements one `referencePricesFor` runs. Every line has its own quantity, starting at
   * `from`, so no line is answered from the pricing cache of an earlier call.
   */
  async function statementsFor(lines: number, from: number): Promise<number> {
    const rfqService = h.container.resolve('rfqService') as {
      referencePricesFor(request: unknown): Promise<unknown[]>;
    };
    let statements = 0;
    const untap = tapStatements(h.em(), () => {
      statements += 1;
    });
    try {
      const out = await rfqService.referencePricesFor({
        owner: { customerAccountId: TEST_CUSTOMER_ID, organizationId: TEST_ORGANIZATION_ID },
        salesChannelId: null,
        lines: Array.from({ length: lines }, (_, i) => ({ productId: SEED_PRODUCT_101_ID, quantity: from + i })),
      });
      expect(out).toHaveLength(lines);
    } finally {
      untap();
    }
    return statements;
  }

  it('1,000 lines cost no more than 100 lines plus one product read per further 100', async () => {
    // Warm-up: the first resolution reads what any later one finds cached (the precedence).
    await statementsFor(10, 100_000);
    const hundred = await statementsFor(100, 200_000);
    const thousand = await statementsFor(QUOTE_REQUEST_LINE_ITEMS_MAX, 300_000);
    expect(hundred).toBeGreaterThan(0);
    expect(thousand - hundred, `100 lines: ${hundred}, 1,000 lines: ${thousand}`).toBeLessThanOrEqual(
      QUOTE_REQUEST_LINE_ITEMS_MAX / 100 - 1,
    );
  });
});
