import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { QuoteRequestDocumentData } from '@endora-commerce/contracts';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { OTHER_TEST_ORGANIZATION_ID, TEST_CUSTOMER_ID, TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';
import {
  buyerChannelIds,
  createMinimumProduct,
  minimumFixtureRun,
  type MinimumProductFixture,
} from '../../helpers/order-minimum-fixture.js';
import { clearProductScopes, setChannelAudience, setLanguageStatus } from '../../helpers/product-scope-fixture.js';

/**
 * Issue #1932 — the quote PDF links a line's product page only when the quote's
 * Organization can open that page on the quote's channel, in the scope language
 * of the layout (`catalogProductAvailabilityPort.filterAvailable`, the order the
 * `effectiveKeys` contract asks of a buyer-facing caller). A line whose product
 * is outside the Organization's audience, archived, or switched off in that
 * language keeps its name, SKU and attributes and prints no link.
 *
 * The products are made unavailable after the quote is raised, as an operator's
 * quote and a later archive produce them.
 */

const ADMIN = { b2b_session: 'stub-admin-session' };
const QR = '/api/v1/admin/quote-requests';
const STOREFRONT = 'https://links-1932.example.com';

describe('issue #1932 — quote PDF product links follow availability [integration]', () => {
  let h: BackendServerHandle;
  const RUN = minimumFixtureRun();
  let available: MinimumProductFixture;
  let outOfAudience: MinimumProductFixture;
  let archived: MinimumProductFixture;
  let languageOff: MinimumProductFixture;
  let quoteId: string;
  let language: string;

  const sql = (query: string, params: unknown[] = []) => h.em().getConnection().execute(query, params);

  beforeAll(async () => {
    h = await setupBackendServer();
    const em = h.em();
    const channels = await buyerChannelIds(em);
    const product = (tag: string, nameEn: string) =>
      createMinimumProduct(em, { sku: `I1932-${tag}-${RUN}`, nameEn, namePl: `${nameEn} PL`, channelIds: channels });
    available = await product('AVAIL', 'Available bolt');
    outOfAudience = await product('AUD', 'Restricted bolt');
    archived = await product('ARCH', 'Archived bolt');
    languageOff = await product('LANG', 'Silent bolt');

    const res = await h.app.inject({
      method: 'POST',
      url: QR,
      cookies: ADMIN,
      payload: {
        organizationId: TEST_ORGANIZATION_ID,
        customerAccountId: TEST_CUSTOMER_ID,
        items: [available, outOfAudience, archived, languageOff].map((p) => ({
          productId: p.id,
          quantity: 1,
          agreedUnitPrice: 10,
        })),
      },
    });
    expect(res.statusCode, res.body).toBe(201);
    quoteId = (res.json() as { data: { id: string } }).data.id;

    const [row] = (await sql(
      `select coalesce(q.sales_channel_id, (select id from sales_channels where system_default limit 1)) as channel_id
         from quote_requests q where q.id = ?`,
      [quoteId],
    )) as { channel_id: string }[];
    const channelId = row!.channel_id;
    const [channel] = (await sql(`select default_language from sales_channels where id = ?`, [channelId])) as {
      default_language: string;
    }[];
    language = channel!.default_language;

    await setChannelAudience(em, outOfAudience.id, channels, {
      visibility: 'organization_restricted',
      allowedOrganizationIds: [OTHER_TEST_ORGANIZATION_ID],
    });
    await sql('update "products" set "archived_at" = ? where "id" = ?', [new Date(), archived.id]);
    await setLanguageStatus(em, languageOff.id, channelId, language, 'inactive');
  }, 90_000);

  afterAll(async () => {
    if (!h) return;
    await sql('update "products" set "archived_at" = null where "id" = ?', [archived.id]);
    await clearProductScopes(h.em(), [available.id, outOfAudience.id, archived.id, languageOff.id]);
    await teardownBackendServer(h);
  });

  it('links only the products the Organization can open; every line keeps its name and SKU', async () => {
    vi.stubEnv('STOREFRONT_BASE_URL', STOREFRONT);
    const renderer = h.container.resolve('documentRenderer') as { buildDefinition: (input: unknown) => Promise<unknown> };
    const spy = vi.spyOn(renderer, 'buildDefinition');
    try {
      const pdf = await h.app.inject({ method: 'GET', url: `${QR}/${quoteId}/pdf?language=${language}`, cookies: ADMIN });
      expect(pdf.statusCode, pdf.body).toBe(200);
      const { data } = spy.mock.calls[0]![0] as { data: QuoteRequestDocumentData };
      const byProduct = new Map(data.lines.map((line) => [line.productId, line]));

      const link = byProduct.get(available.id)!.productUrl;
      expect(link).not.toBeNull();
      expect(link!.startsWith(STOREFRONT)).toBe(true);

      const unavailable = [outOfAudience, archived, languageOff];
      expect(Object.fromEntries(unavailable.map((p) => [p.sku, byProduct.get(p.id)!.productUrl]))).toEqual(
        Object.fromEntries(unavailable.map((p) => [p.sku, null])),
      );
      for (const product of unavailable) {
        const line = byProduct.get(product.id)!;
        expect(line.sku, product.sku).toBe(product.sku);
        expect(line.productName.trim(), product.sku).not.toBe('');
      }
    } finally {
      spy.mockRestore();
      vi.unstubAllEnvs();
    }
  });
});
