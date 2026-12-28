import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  PRODUCT_REVIEWS_SETTING_CODES as CODES,
  PRODUCT_REVIEWS_STOREFRONT_CACHE_TAGS as TAGS,
  productReviewsListingResponseSchema,
} from '@endora-commerce/contracts';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { PR_CHANNEL_A, PR_CHANNEL_B, resetReviewSettings, setReviewSetting } from '../../helpers/seed-product-reviews.js';

/**
 * Issue #2973 — the channel's **Average on product lists**, read by the storefront before it asks for any
 * summaries. The answer follows the request channel's own settings, and a change of either setting behind
 * it, in either direction, drops the tag the storefront keeps it under.
 */

describe('product_reviews — the listing setting (#2973)', () => {
  let h: BackendServerHandle;
  const revalidate = vi.fn(async (_tags: string[]) => undefined);

  beforeAll(async () => {
    h = await setupBackendServer({
      moduleOverrides: { productReviewsStorefrontRevalidator: { revalidate, setLogger: () => undefined } },
    });
  }, 120_000);

  afterEach(async () => {
    await resetReviewSettings(h);
    revalidate.mockClear();
  });

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  const listingOn = async (channelCode: string): Promise<boolean> => {
    const res = await h.app.inject({ method: 'GET', url: '/api/v1/product-reviews/listing', headers: { 'x-sales-channel': channelCode } });
    expect(res.statusCode, res.body).toBe(200);
    return productReviewsListingResponseSchema.parse(res.json()).data.listingStars;
  };

  it('follows each channel’s own listing stars', async () => {
    expect([await listingOn(PR_CHANNEL_A), await listingOn(PR_CHANNEL_B)]).toEqual([true, true]);
    await setReviewSetting(h, CODES.LISTING_STARS, false, [PR_CHANNEL_A]);
    expect([await listingOn(PR_CHANNEL_A), await listingOn(PR_CHANNEL_B)]).toEqual([false, true]);
    await setReviewSetting(h, CODES.LISTING_STARS, false);
    await setReviewSetting(h, CODES.LISTING_STARS, true, [PR_CHANNEL_B]);
    expect([await listingOn(PR_CHANNEL_A), await listingOn(PR_CHANNEL_B)]).toEqual([false, true]);
  });

  it('is false on a channel that offers no reviews, whatever its listing stars', async () => {
    await setReviewSetting(h, CODES.CHANNEL_ENABLED, false, [PR_CHANNEL_B]);
    expect([await listingOn(PR_CHANNEL_A), await listingOn(PR_CHANNEL_B)]).toEqual([true, false]);
    await setReviewSetting(h, CODES.CHANNEL_ENABLED, true, [PR_CHANNEL_B]);
    expect(await listingOn(PR_CHANNEL_B)).toBe(true);
  });

  it.each([CODES.CHANNEL_ENABLED, CODES.LISTING_STARS])('a change of %s drops the storefront’s tag, on → off and off → on', async (code) => {
    for (const [direction, value] of [
      ['on → off', false],
      ['off → on', true],
    ] as const) {
      revalidate.mockClear();
      await setReviewSetting(h, code, value, [PR_CHANNEL_A]);
      await vi.waitFor(() => expect(revalidate.mock.calls.flat(), direction).toContainEqual(expect.arrayContaining([TAGS.all])));
      expect(await listingOn(PR_CHANNEL_A), direction).toBe(value);
    }
  });
});
