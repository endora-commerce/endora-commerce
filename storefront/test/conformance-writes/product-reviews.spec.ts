import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';

import { canonicalOf, canonicalPathOf } from '../conformance/assertions';
import { reviewDisagreements } from '../conformance/reviews-agree';
import {
  Restorations,
  approveReview,
  createProduct,
  defaultChannel,
  servedHtml,
  signInAdmin,
  signInBuyer,
  submitReview,
  switchModuleOn,
  until,
  type AdminApi,
  type Buyer,
  type Channel,
} from './operator';

/**
 * The reviews of a product on a **running** storefront (`specs/215-product-reviews/` SC-003, FR-035).
 *
 * A buyer writes a review and an operator publishes it, both through the API; the page then served
 * must state one count in its text, its list and its structured data. The module is off on a new
 * shop, so the run switches it on, and `afterAll` puts back everything it changed.
 */
const tag = randomUUID().slice(0, 8);
/**
 * A stack whose backend tells the storefront of a change answers at once; without that the storefront
 * keeps a page of reviews for 60 s and reads it again on the request after them.
 */
const READ_AGAIN_WITHIN_MS = 120_000;
const TITLE = `Sturdy & "square" ${tag}`;

test.describe('a product page and its reviews', () => {
  const restorations = new Restorations();
  let admin: AdminApi;
  let buyer: Buyer;
  let channel: Channel;

  test.beforeAll(async () => {
    admin = await signInAdmin();
    channel = await defaultChannel(admin);
    expect(channel.anonymousAccess, `the channel ${channel.code} must be open to anonymous visitors before this runs`).toBe(true);
    buyer = await signInBuyer();
    await switchModuleOn(admin, restorations, 'product_reviews');
  });

  test.afterAll(async () => {
    await restorations.runAll();
  });

  test('state the same count and the same reviews in the text and in the structured data', async () => {
    const product = await createProduct(admin, restorations, { sku: `T3056-${tag}`.toUpperCase(), name: `T3056 ${tag}` });
    const path = channel.at(`/p/${product.slug}`);
    const page = (address: string, holds: (html: string) => boolean) =>
      until(address, () => servedHtml(address), (html) => html !== null && holds(html), READ_AGAIN_WITHIN_MS).then(({ value }) => value!);

    // Before the operator decides, the page has its section and no rating.
    const review = await submitReview(admin, restorations, buyer, {
      productId: product.id,
      rating: 4,
      title: TITLE,
      body: 'Holds <b>what</b> it promises.',
      displayName: 'Anna K.',
    });
    const waiting = await page(path, (html) => html.includes('id="reviews"'));
    expect(waiting).not.toContain(tag + '</h3>');
    expect(waiting).not.toContain('aggregateRating');

    await approveReview(admin, review);
    const published = await page(path, (html) => html.includes('aggregateRating'));
    const locale = /<html\b[^>]*\blang="([^"]+)"/u.exec(published)![1]!;
    expect(reviewDisagreements(published, locale)).toEqual([]);

    // FR-035: a further page of reviews is still the product's page.
    const further = await page(`${path}?reviewsPage=2`, () => true);
    for (const html of [published, further]) expect(canonicalPathOf(canonicalOf(html)!)).toBe(path);
  });
});
