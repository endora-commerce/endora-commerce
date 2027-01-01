import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  QUOTE_LINE_CATALOG_NEUTRAL_ENTRY,
  QUOTE_LINE_CATALOG_LINES_MAX,
  quoteLineCatalogKey,
  quoteLineCatalogSchema,
} from '@endora-commerce/contracts';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { SEED_PRODUCT_101_ID } from '../../helpers/seed-catalog.js';
import { TEST_CUSTOMER_ID, TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';
import { setupVisibilityLinesFixture, type VisibilityLinesFixture } from '../../helpers/visibility-lines-fixture.js';
import { Product } from '../../helpers/package-entities.js';
import { ADMIN, scopePort } from '../../integration/product_visibility_rules/fixtures.js';

/**
 * `specs/208-quote-line-editing/` stage 4 (stage 3 review; `contracts/quote-line-api.md` §3) — `GET
 * :id/line-catalog` has no line cap of its own: it answers every line the quote holds. A quote holds at
 * most `REQUEST_LINE_ITEMS_MAX` (200) lines through any write route, so this file puts more there
 * directly (250 extra rows) and holds that:
 *
 *  - every line is answered, one entry per distinct line;
 *  - the number of port calls is the same for a quote of one line and of 251 lines — one call per port
 *    per request, never one per line or per chunk — for the platform administrator and for a restricted
 *    one (one `checkLines` for every line).
 */
const QR = '/api/v1/admin/quote-requests';
const MANY = 250;

describe('quote_requests — GET line-catalog over more than 200 lines (spec 208)', () => {
  let h: BackendServerHandle;
  let fx: VisibilityLinesFixture;
  let small: string;
  let big: string;
  const productIds: string[] = [];

  const createQuote = async (): Promise<string> => {
    const res = await h.app.inject({
      method: 'POST',
      url: QR,
      cookies: ADMIN,
      payload: {
        organizationId: TEST_ORGANIZATION_ID,
        customerAccountId: TEST_CUSTOMER_ID,
        items: [{ productId: SEED_PRODUCT_101_ID, quantity: 1 }],
      },
    });
    expect(res.statusCode, res.body).toBe(201);
    return (res.json() as { data: { id: string } }).data.id;
  };

  beforeAll(async () => {
    h = await setupBackendServer();
    fx = await setupVisibilityLinesFixture(h);
    small = await createQuote();
    big = await createQuote();

    const em = h.em().fork();
    const stamp = randomUUID().slice(0, 8);
    const products = Array.from({ length: MANY }, (_, i) =>
      em.create(Product, {
        sku: `MANY-${stamp}-${i}`,
        slug: `many-${stamp}-${i}`,
        type: 'simple',
        status: 'active',
        name: `Many ${i}`,
        description: 'spec 208 many lines',
        visibility: 'public',
        attributeValues: {},
      }),
    );
    await em.persist(products).flush();
    productIds.push(...products.map((p) => p.id));
    const conn = em.getConnection();
    const [existing] = await conn.execute<Array<{ line_currency: string }>>(
      'select "line_currency" from "quote_request_items" where "quote_request_id" = ? limit 1',
      [big],
    );
    for (const [i, productId] of productIds.entries()) {
      await conn.execute(
        `insert into "quote_request_items" ("id", "quote_request_id", "product_id", "product_name", "quantity", "line_currency", "position", "created_at", "updated_at")
         values (?, ?, ?, ?, 1, ?, ?, now(), now())`,
        [randomUUID(), big, productId, `Many ${i}`, existing!.line_currency, i + 1],
      );
    }
  }, 5 * 60_000);

  afterAll(async () => {
    if (!h) return;
    await fx?.teardown();
    await teardownBackendServer(h);
  });

  /** Counts the calls of every port the line catalogue reads, while `run` runs. */
  async function countingCalls(run: () => Promise<void>): Promise<Record<string, number>> {
    const targets: Array<[string, Record<string, unknown>, string[]]> = [
      ['catalog', h.container.resolve<Record<string, unknown>>('catalogProductReadPort'), ['findByIds', 'listVariantsByProductIds']],
      ['attributes', h.container.resolve<Record<string, unknown>>('catalogAttributeReadPort'), ['listAll']],
      ['gallery', h.container.resolve<Record<string, unknown>>('galleryService'), ['primaryImageUrls']],
      ['visibility', scopePort(h) as unknown as Record<string, unknown>, ['checkLines', 'resolveScope']],
    ];
    const counts: Record<string, number> = {};
    const restore: Array<() => void> = [];
    for (const [label, target, methods] of targets) {
      for (const method of methods) {
        const original = target[method] as (...args: unknown[]) => unknown;
        counts[`${label}.${method}`] = 0;
        target[method] = (...args: unknown[]) => {
          counts[`${label}.${method}`]! += 1;
          return original.apply(target, args);
        };
        restore.push(() => {
          target[method] = original;
        });
      }
    }
    try {
      await run();
    } finally {
      for (const undo of restore) undo();
    }
    return counts;
  }

  const read = async (quoteId: string, cookies: Record<string, string>) => {
    const res = await h.app.inject({ method: 'GET', url: `${QR}/${quoteId}/line-catalog`, cookies });
    expect(res.statusCode, res.body).toBe(200);
    return quoteLineCatalogSchema.parse((res.json() as { data: unknown }).data);
  };

  it('the quote holds more lines than a write route accepts', async () => {
    const [row] = await h.em().getConnection().execute<Array<{ n: string }>>(
      'select count(*) as "n" from "quote_request_items" where "quote_request_id" = ?',
      [big],
    );
    expect(Number(row!.n)).toBe(MANY + 1);
    expect(MANY + 1).toBeGreaterThan(QUOTE_LINE_CATALOG_LINES_MAX);
  });

  it('answers every line, with the same number of port calls as a one-line quote (platform administrator)', async () => {
    let catalog: Awaited<ReturnType<typeof read>> | undefined;
    const smallCalls = await countingCalls(async () => {
      await read(small, ADMIN);
    });
    const bigCalls = await countingCalls(async () => {
      catalog = await read(big, ADMIN);
    });
    expect(Object.keys(catalog!.entries)).toHaveLength(MANY + 1);
    for (const productId of productIds) {
      const entry = catalog!.entries[quoteLineCatalogKey(productId, null)];
      expect(entry, productId).toBeDefined();
      expect(entry!.exists).toBe(true);
    }
    expect(bigCalls).toEqual(smallCalls);
    expect(bigCalls['catalog.findByIds']).toBe(1);
    expect(bigCalls['gallery.primaryImageUrls']).toBe(1);
  });

  it('a restricted administrator: one visibility check for every line, and the same calls as a one-line quote', async () => {
    let catalog: Awaited<ReturnType<typeof read>> | undefined;
    const smallCalls = await countingCalls(async () => {
      await read(small, fx.restricted.cookies);
    });
    const bigCalls = await countingCalls(async () => {
      catalog = await read(big, fx.restricted.cookies);
    });
    expect(Object.keys(catalog!.entries)).toHaveLength(MANY + 1);
    expect(bigCalls['visibility.checkLines']).toBe(1);
    expect(bigCalls).toEqual(smallCalls);
    // The extra products carry no EUR price, so they are outside the restricted administrator's category.
    expect(catalog!.entries[quoteLineCatalogKey(productIds[0]!, null)]).toEqual(QUOTE_LINE_CATALOG_NEUTRAL_ENTRY);
    expect(catalog!.entries[quoteLineCatalogKey(SEED_PRODUCT_101_ID, null)]!.exists).toBe(true);
  });
});
