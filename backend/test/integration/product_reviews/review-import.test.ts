import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  PRODUCT_REVIEW_CSV_COLUMNS,
  PRODUCT_REVIEW_IMPORT_REFUSALS,
  type ProductReviewImportPort,
  type ProductReviewImportRow,
} from '@endora-commerce/contracts';
import { resolveTenantContext } from '@endora-commerce/platform/composition';
import { expectNoAuditValues } from '@endora-commerce/test-kit/audit';
import type { StorefrontRevalidator } from '@endora-commerce/platform/http';
import { runWithTenantContext } from '../../../src/tenancy/tenant-context.js';
import { ProductVariant } from '../../helpers/package-entities.js';
import {
  SEED_PRODUCT_101_ID,
  SEED_PRODUCT_101_SKU as sku101,
  SEED_PRODUCT_102_ID,
  SEED_PRODUCT_102_SKU as sku102,
} from '../../helpers/seed-catalog.js';
import {
  PR_CHANNEL_A,
  channelIdOf,
  clearProductReviews,
  insertReview,
  insertUnlistedProduct,
  offerEnglishOnChannelA,
  readRows,
} from '../../helpers/seed-product-reviews.js';
import { TEST_CUSTOMER_ID, TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';

/**
 * `specs/215-product-reviews/` T086 — `productReviewImportPort` against Postgres and the real ports
 * (contracts/import-csv.md §1; FR-050 – FR-055, SC-006).
 */

const RUN = randomUUID().slice(0, 8);
const ADMIN = { kind: 'admin', adminUserId: randomUUID() } as const;

describe('product_reviews — import of historical reviews', () => {
  let h: BackendServerHandle;
  let channelId: string;
  const variantSku = `PR-IMPORT-V-${RUN}`;

  beforeAll(async () => {
    h = await setupBackendServer();
    await offerEnglishOnChannelA(h);
    channelId = await channelIdOf(h, PR_CHANNEL_A);
    const em = h.em().fork();
    await em.persist(em.create(ProductVariant, { parentProductId: SEED_PRODUCT_102_ID, sku: variantSku, variantAttributeValues: {} } as never)).flush();
  }, 120_000);

  afterEach(async () => {
    vi.restoreAllMocks();
    await clearProductReviews(h);
  });

  afterAll(async () => {
    if (h) {
      await clearProductReviews(h);
      await readRows(h, `delete from "product_variants" where "sku" = ?`, [variantSku]);
    }
    await teardownBackendServer(h);
  });

  const port = () => h.container.resolve<ProductReviewImportPort>('productReviewImportPort');
  const as = <T>(work: () => Promise<T>, reach: Parameters<typeof resolveTenantContext>[1] = { allowAll: true }): Promise<T> =>
    runWithTenantContext(resolveTenantContext(ADMIN, reach), work);
  const importRows = (rows: readonly ProductReviewImportRow[], options: { dryRun?: boolean; language?: string } = {}) =>
    as(() => port().importBatch(rows, { dryRun: false, language: 'en', ...options }));
  const exported = (reach?: Parameters<typeof resolveTenantContext>[1]) =>
    as(async () => {
      const rows: ProductReviewImportRow[] = [];
      for await (const row of port().exportRows()) rows.push(row);
      return rows;
    }, reach);

  let next = 0;
  const row = (overrides: Partial<ProductReviewImportRow> = {}): ProductReviewImportRow => ({
    ...(Object.fromEntries(PRODUCT_REVIEW_CSV_COLUMNS.map((column) => [column, ''])) as ProductReviewImportRow),
    sku: sku101,
    rating: '5',
    created_at: '2019-04-02T08:30:00Z',
    language: 'pl-PL',
    channel: PR_CHANNEL_A,
    source: 'magento2',
    external_id: `${RUN}-${(next += 1)}`,
    ...overrides,
  });
  const stored = () => readRows(h, `select * from "product_reviews" order by "created_at", "external_id"`);
  const summaries = () =>
    readRows(h, `select "product_id", "language", "review_count", "rating_sum", "verified_count" from "product_review_rating_summaries" order by "product_id", "language"`);
  const imports = async (from: Date) => (await h.auditLogService.query({ action: 'product_review.import' })).filter((entry) => entry.actedAt >= from);

  it('stores a review as its source had it, with no author, marked as imported', async () => {
    const report = await importRows([
      row({
        rating: '4.5',
        title: ' Świetne ',
        body: 'Działa\nod lat',
        author_name: 'Jan K.',
        reply: 'Dziękujemy',
        verified_at_source: 'true',
        external_id: 'full',
      }),
    ]);
    expect(report).toEqual({ imported: 1, skippedDuplicates: 0, errors: [] });
    const [review] = await stored();
    expect(review).toMatchObject({
      product_id: SEED_PRODUCT_101_ID,
      sales_channel_id: channelId,
      language: 'pl-PL',
      rating: 5,
      title: 'Świetne',
      body: 'Działa\nod lat',
      display_name: 'Jan K.',
      status: 'approved',
      rejection_reason: null,
      internal_note: null,
      verified: true,
      verification_basis: 'source',
      verified_order_id: null,
      verified_checked_at: null,
      source: 'import',
      external_source: 'magento2',
      external_id: 'full',
      customer_account_id: null,
      organization_id: null,
      reply_body: 'Dziękujemy',
      reply_admin_user_id: null,
    });
    const at = new Date('2019-04-02T08:30:00Z');
    expect([review!['created_at'], review!['authored_at'], review!['replied_at']].map((date) => new Date(date as string))).toEqual([at, at, at]);
    expect(await summaries()).toEqual([
      { product_id: SEED_PRODUCT_101_ID, language: 'pl-PL', review_count: 1, rating_sum: 5, verified_count: 1 },
    ]);
  });

  it('reads the optional columns by their defaults and the others by their rules', async () => {
    const report = await importRows([
      row({ external_id: 'a', created_at: '2018-01-01', sku: variantSku, language: 'en-GB', rating: '1,4' }),
      row({ external_id: 'b', created_at: '2018-01-02 10:15:00', status: 'pending', verified_at_source: 'false' }),
      row({ external_id: 'c', created_at: '2018-01-03T00:00:00+02:00', status: 'rejected', reply: 'Hm', reply_at: '2018-02-03', sku: sku102 }),
    ]);
    expect(report).toMatchObject({ imported: 3, errors: [] });
    const [a, b, c] = await stored();
    // A variant's SKU is its product's; the language is written as the channel spells it.
    expect(a).toMatchObject({ product_id: SEED_PRODUCT_102_ID, language: 'en-US', rating: 1, display_name: null, verified: false, verification_basis: null });
    expect(b).toMatchObject({ status: 'pending', verified: false });
    expect(new Date(b!['created_at'] as string)).toEqual(new Date('2018-01-02T10:15:00Z'));
    expect(c).toMatchObject({ status: 'rejected', rejection_reason: 'other', internal_note: 'Rejected in the source system; imported.' });
    expect(new Date(c!['created_at'] as string)).toEqual(new Date('2018-01-02T22:00:00Z'));
    expect(new Date(c!['replied_at'] as string)).toEqual(new Date('2018-02-03T00:00:00Z'));
    // Only the approved one is counted.
    expect(await summaries()).toMatchObject([{ product_id: SEED_PRODUCT_102_ID, review_count: 1 }]);
  });

  it('takes a date without a time up to today’s date anywhere, and an offset in each form ISO 8601 allows', async () => {
    // 00:30 on 10 July in the time zone furthest ahead (UTC+14), still 9 July in UTC.
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-07-09T10:30:00Z') });
    try {
      const report = await importRows([
        row({ external_id: 'today', created_at: '2026-07-10', reply: 'Hm', reply_at: '2026-07-10' }),
        row({ external_id: 'tomorrow', created_at: '2026-07-11' }),
        row({ external_id: 'later-today', created_at: '2026-07-09T12:31:00+02:00' }),
        row({ external_id: 'hours', created_at: '2018-01-03 00:00:00+02' }),
        row({ external_id: 'no-colon', created_at: '2018-01-03T00:00:00+0200' }),
      ]);
      expect(report.errors.map(({ index, code }) => [index, code])).toEqual([[1, 'invalid_created_at'], [2, 'invalid_created_at']]);
    } finally {
      vi.useRealTimers();
    }
    const written = new Map((await stored()).map((review) => [review['external_id'], review]));
    const at = (id: string, column = 'created_at') => new Date(written.get(id)![column] as string).toISOString();
    // Never later than the import itself.
    expect([at('today'), at('today', 'replied_at')]).toEqual(['2026-07-09T10:30:00.000Z', '2026-07-09T10:30:00.000Z']);
    expect([at('hours'), at('no-colon')]).toEqual(['2018-01-02T22:00:00.000Z', '2018-01-02T22:00:00.000Z']);
  });

  it('refuses each bad row by its place and reason, imports the others, and a dry run says the same and writes nothing', async () => {
    const from = new Date();
    const tomorrow = new Date(Date.now() + 86_400_000).toISOString();
    const deleted = await insertUnlistedProduct(h);
    const [{ sku: deletedSku } = { sku: '' }] = await readRows<{ sku: string }>(h, `update "products" set "deleted_at" = now() where "id" = ? returning "sku"`, [deleted]);
    const bad: ReadonlyArray<readonly [Partial<ProductReviewImportRow>, string]> = [
      [{ sku: 'no-such-sku' }, 'unknown_sku'],
      [{ sku: deletedSku }, 'unknown_sku'],
      // A SKU is compared as it is written: two that differ in case are two products.
      [{ sku: sku101.toLowerCase() === sku101 ? sku101.toUpperCase() : sku101.toLowerCase() }, 'unknown_sku'],
      [{ sku: '' }, 'unknown_sku'],
      [{ rating: '5.5' }, 'invalid_rating'],
      [{ rating: '0.4' }, 'invalid_rating'],
      [{ rating: 'five' }, 'invalid_rating'],
      [{ title: 'x'.repeat(121) }, 'title_too_long'],
      [{ body: 'x'.repeat(5001) }, 'body_too_long'],
      [{ author_name: 'jan@example.test' }, 'invalid_author_name'],
      [{ author_name: 'x'.repeat(61) }, 'invalid_author_name'],
      [{ created_at: '' }, 'invalid_created_at'],
      [{ created_at: '02.04.2019' }, 'invalid_created_at'],
      [{ created_at: '2019-02-30' }, 'invalid_created_at'],
      [{ created_at: tomorrow }, 'invalid_created_at'],
      [{ channel: 'no_such_channel' }, 'unknown_channel'],
      [{ language: 'de-DE' }, 'language_not_offered'],
      [{ language: '' }, 'language_not_offered'],
      [{ status: 'published' }, 'invalid_status'],
      [{ verified_at_source: 'yes' }, 'invalid_verified_at_source'],
      [{ verified_at_source: 'true', source: '' }, 'verified_requires_source'],
      [{ verified_at_source: 'true', external_id: '' }, 'verified_requires_source'],
      [{ source: '' }, 'invalid_source'],
      [{ source: 'Magento 2' }, 'invalid_source'],
      [{ external_id: '' }, 'invalid_external_id'],
      [{ external_id: 'x'.repeat(129) }, 'invalid_external_id'],
      [{ reply: 'x'.repeat(2001) }, 'reply_too_long'],
      [{ reply: 'Hi', reply_at: 'soon' }, 'invalid_reply_at'],
    ];
    expect(new Set(bad.map(([, code]) => code))).toEqual(new Set(PRODUCT_REVIEW_IMPORT_REFUSALS));
    const rows = [row(), ...bad.map(([overrides]) => row(overrides)), row()];
    try {
      const dry = await importRows(rows, { dryRun: true });
      expect(await stored()).toEqual([]);
      expect(await summaries()).toEqual([]);
      expect(await imports(from)).toEqual([]);
      expect(dry.imported).toBe(2);
      expect(dry.errors.map(({ index, code }) => [index, code])).toEqual(bad.map(([, code], place) => [place + 1, code]));
      expect(dry.errors[0]!.reason).toBe('No product has the SKU “no-such-sku”.');
      expect((await importRows(rows, { dryRun: true, language: 'pl' })).errors[0]!.reason).toBe('Żaden produkt nie ma SKU „no-such-sku”.');
      expect(await importRows(rows)).toEqual(dry);
      expect(await stored()).toHaveLength(2);
    } finally {
      await readRows(h, `delete from "products" where "id" = ?`, [deleted]);
    }
  });

  it('skips and counts what it imported before, what the file repeats and what this shop wrote itself', async () => {
    const own = await insertReview(h, { productId: SEED_PRODUCT_101_ID, salesChannelId: channelId });
    const [first, second] = [row(), row()];
    // A refused row does not reserve its id for the good one after it.
    const corrected = row({ rating: '9' });
    const file = [first, second, { ...first, rating: '1' }, row({ source: 'endora', external_id: own.toUpperCase() }), corrected, { ...corrected, rating: '3' }];
    const expected = { imported: 3, skippedDuplicates: 2, errors: [expect.objectContaining({ index: 4 })] };
    expect(await importRows(file, { dryRun: true })).toEqual(expected);
    expect(await importRows(file)).toEqual(expected);
    // The same id from another system is another review.
    expect(await importRows([...file, { ...first, source: 'shopware' }])).toMatchObject({ imported: 1, skippedDuplicates: 5 });
    const from = new Date();
    expect(await importRows(file)).toMatchObject({ imported: 0, skippedDuplicates: 5 });
    // An import that wrote nothing records nothing.
    expect(await imports(from)).toEqual([]);
  });

  it('two imports of one file at once store each review once', async () => {
    const file = Array.from({ length: 40 }, () => row());
    const reports = await Promise.all([importRows(file), importRows(file)]);
    expect(reports.map((report) => report.imported).sort((a, b) => a - b)).toEqual([0, 40]);
    expect(await stored()).toHaveLength(40);
  });

  it('writes 500 rows per Command, whose entry holds counts, and drops each touched product from the storefront', async () => {
    const from = new Date();
    const revalidate = vi.spyOn(h.container.resolve<StorefrontRevalidator>('productReviewsStorefrontRevalidator'), 'revalidate').mockResolvedValue();
    const file = Array.from({ length: 995 }, (_, n) =>
      row({ sku: n % 2 === 0 ? sku102 : sku101, body: 'S215-IMPORT-BODY', author_name: 'S215-IMPORT-NAME', ...(n < 3 ? { verified_at_source: 'true' } : {}) }),
    );
    // SC: 1,000 rows, three with an unknown SKU and two rated 6.
    const bad = [row({ sku: 'x' }), row({ sku: 'x' }), row({ sku: 'x' }), row({ rating: '6' }), row({ rating: '6' })];
    expect(await importRows([...bad, ...file])).toMatchObject({ imported: 995, errors: { length: 5 } });
    const entries = await imports(from);
    expect(entries.map((entry) => entry.stateAfter)).toEqual(
      expect.arrayContaining([
        { imported: 495, duplicates: 0, verifiedAtSource: 3, notVerified: 492 },
        { imported: 500, duplicates: 0, verifiedAtSource: 0, notVerified: 500 },
      ]),
    );
    expect(entries).toHaveLength(2);
    expectNoAuditValues(entries as never, ['S215-IMPORT-BODY', 'S215-IMPORT-NAME', RUN]);
    expect(await summaries()).toMatchObject([{ review_count: 497 }, { review_count: 498 }].sort((a, b) => a.review_count - b.review_count));
    const tags = [...new Set(revalidate.mock.calls.flatMap(([dropped]) => dropped))].sort();
    expect(tags).toEqual(['product_reviews:summaries', `product_reviews:product:${SEED_PRODUCT_101_ID}`, `product_reviews:product:${SEED_PRODUCT_102_ID}`].sort());
    expect(await importRows([...bad, ...file])).toMatchObject({ imported: 0, skippedDuplicates: 995 });
    expect(await stored()).toHaveLength(995);
  }, 60_000);

  it('exports every review so that the file imports elsewhere and changes nothing here', async () => {
    const own = await insertReview(h, {
      productId: SEED_PRODUCT_101_ID,
      salesChannelId: channelId,
      author: { customerAccountId: TEST_CUSTOMER_ID, organizationId: TEST_ORGANIZATION_ID },
      overrides: { language: 'pl-PL', verified: true, verification_basis: 'order', title: '=1+1', created_at: '2024-05-06T07:08:09Z' },
    });
    const source = row({ status: 'rejected', reply: 'Hm', reply_at: '2020-01-02T00:00:00.000Z', author_name: 'Ola', body: 'Tekst', created_at: '2019-04-02T08:30:00.000Z' });
    await importRows([source]);
    const rows = await exported();
    expect(rows).toHaveLength(2);
    expect(rows).toEqual(
      expect.arrayContaining([
        { ...source, verified_at_source: 'false' },
        {
          ...row(),
          rating: '4',
          title: '=1+1',
          created_at: '2024-05-06T07:08:09.000Z',
          status: 'approved',
          verified_at_source: 'true',
          source: 'endora',
          external_id: own,
        },
      ]),
    );
    expect(await importRows(rows)).toEqual({ imported: 0, skippedDuplicates: 2, errors: [] });
  });

  it('an administrator limited to some organisations exports theirs and imports nothing', async () => {
    const reach = { allowAll: false, allowedOrganizationIds: [TEST_ORGANIZATION_ID] };
    const own = await insertReview(h, {
      productId: SEED_PRODUCT_101_ID,
      salesChannelId: channelId,
      author: { customerAccountId: TEST_CUSTOMER_ID, organizationId: TEST_ORGANIZATION_ID },
    });
    await insertReview(h, { productId: SEED_PRODUCT_102_ID, salesChannelId: channelId, author: { customerAccountId: randomUUID(), organizationId: randomUUID() } });
    await importRows([row()]);
    expect((await exported(reach)).map((review) => review.external_id)).toEqual([own]);
    for (const dryRun of [true, false]) {
      await expect(as(() => port().importBatch([row()], { dryRun, language: 'en' }), reach)).rejects.toMatchObject({
        statusCode: 403,
        code: 'PRODUCT_REVIEW_IMPORT_UNSCOPED_ONLY',
      });
    }
    expect(await stored()).toHaveLength(3);
  });
});
