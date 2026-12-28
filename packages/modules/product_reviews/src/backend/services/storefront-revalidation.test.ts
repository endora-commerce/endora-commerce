import { describe, expect, it, vi } from 'vitest';
import { ModuleDisabledError } from '@endora-commerce/platform/kernel';
import {
  PRODUCT_REVIEW_EVENTS,
  PRODUCT_REVIEWS_SETTING_CODES as CODES,
  PRODUCT_REVIEWS_STOREFRONT_CACHE_TAGS as TAGS,
} from '@endora-commerce/contracts';
import {
  PRODUCT_REVIEWS_CACHE_SETTING_CODES,
  PRODUCT_REVIEWS_SETTINGS_FINGERPRINT_KEY,
  ProductReviewsRevalidation,
  SettingsFingerprintPass,
  settingsFingerprintOf,
} from './storefront-revalidation.js';
import type { ChannelReviewSettings } from './review-scope.js';

/**
 * `specs/215-product-reviews/` T050 — what drops the storefront's cached reviews (research R-19,
 * FR-039; review S6, re-review N-new-6).
 */

const PRODUCT = 'c0000000-0000-4000-8000-000000000001';
const OTHER = 'c0000000-0000-4000-8000-000000000002';
const CHANNEL = 'd0000000-0000-4000-8000-000000000001';
const NOW = new Date('2026-12-22T12:00:00.000Z');

function harness(revalidate: (tags: string[]) => Promise<void> = async () => undefined) {
  const revalidator = { revalidate: vi.fn(revalidate) };
  const warn = vi.fn();
  return { revalidator, warn, revalidation: new ProductReviewsRevalidation({ revalidator: () => revalidator, log: { warn } }) };
}

const SETTINGS: ChannelReviewSettings = {
  offered: true,
  submissionPolicy: 'signed_in',
  moderationMode: 'manual',
  pool: 'own',
  languageDisplay: 'all',
  pageSize: 10,
  listingStars: true,
  verificationStatement: {},
};

describe('the review events', () => {
  it('each of the five drops the product and the listing summaries', async () => {
    for (const eventName of Object.values(PRODUCT_REVIEW_EVENTS)) {
      const h = harness();
      await h.revalidation.onReviewEvent({ eventId: 'e', occurredAt: NOW.toISOString(), reviewId: 'r', productId: PRODUCT, salesChannelId: CHANNEL });
      expect(h.revalidator.revalidate, eventName).toHaveBeenCalledWith([`product_reviews:product:${PRODUCT}`, 'product_reviews:summaries']);
    }
  });

  it('a payload without a product id drops nothing', async () => {
    const h = harness();
    await h.revalidation.onReviewEvent({ reviewId: 'r' });
    await h.revalidation.onReviewEvent(null);
    expect(h.revalidator.revalidate).not.toHaveBeenCalled();
  });
});

describe('the writes a Command emits no event for', () => {
  it('drops each touched product once, and the summaries', async () => {
    const h = harness();
    await h.revalidation.products([PRODUCT, OTHER, PRODUCT]);
    expect(h.revalidator.revalidate).toHaveBeenCalledWith([`product_reviews:product:${PRODUCT}`, `product_reviews:product:${OTHER}`, 'product_reviews:summaries']);
  });

  it('drops nothing for no product', async () => {
    const h = harness();
    await h.revalidation.products([]);
    expect(h.revalidator.revalidate).not.toHaveBeenCalled();
  });

  it('a revalidator failure fails nothing and is logged without the tags', async () => {
    const h = harness(() => Promise.reject(new Error('storefront down')));
    await expect(h.revalidation.products([PRODUCT])).resolves.toBeUndefined();
    await expect(h.revalidation.all()).resolves.toBeUndefined();
    expect(h.warn).toHaveBeenCalledTimes(2);
  });

  it('does not swallow a module-disabled refusal', async () => {
    const h = harness(() => Promise.reject(new ModuleDisabledError('product_reviews')));
    await expect(h.revalidation.products([PRODUCT])).rejects.toBeInstanceOf(ModuleDisabledError);
    expect(h.warn).not.toHaveBeenCalled();
  });
});

describe('a settings change (review S6)', () => {
  it('names the eight channel settings the public answers depend on, and no other', () => {
    expect([...PRODUCT_REVIEWS_CACHE_SETTING_CODES].sort()).toEqual(
      [
        CODES.CHANNEL_ENABLED,
        CODES.SUBMISSION_POLICY,
        CODES.MODERATION_MODE,
        CODES.CHANNEL_POOL,
        CODES.LANGUAGE_DISPLAY,
        CODES.PAGE_SIZE,
        CODES.LISTING_STARS,
        CODES.VERIFICATION_STATEMENT,
      ].sort(),
    );
  });

  it('of one of them drops every cached review and the summaries', async () => {
    for (const settingCode of PRODUCT_REVIEWS_CACHE_SETTING_CODES) {
      const h = harness();
      await h.revalidation.onSettingChanged({ settingCode, salesChannelIds: [CHANNEL], globalValueUpdated: false });
      expect(h.revalidator.revalidate, settingCode).toHaveBeenCalledWith(['product_reviews:all', 'product_reviews:summaries']);
    }
  });

  it('of the two the listing read depends on, either way and by write or reset, drops the tag that read carries (#2973)', async () => {
    // `GET /listing` is `channel_enabled && listing_stars`; the storefront keeps it under `TAGS.all`. The
    // event names the setting and the channels, never the value, so on → off and off → on are the same
    // payload here; `listing-setting.test.ts` writes both directions through the settings API.
    for (const settingCode of [CODES.CHANNEL_ENABLED, CODES.LISTING_STARS]) {
      for (const [write, payload] of [
        ['one channel', { settingCode, salesChannelIds: [CHANNEL], globalValueUpdated: false, valueType: 'boolean' }],
        ['every channel', { settingCode, salesChannelIds: [], globalValueUpdated: true, valueType: 'boolean' }],
        ['a reset of every channel', { settingCode, salesChannelIds: [], globalValueUpdated: true, valueType: 'boolean' }],
      ] as const) {
        const h = harness();
        await h.revalidation.onSettingChanged(payload);
        expect(h.revalidator.revalidate, `${settingCode}: ${write}`).toHaveBeenCalledTimes(1);
        expect(h.revalidator.revalidate.mock.calls[0]![0], `${settingCode}: ${write}`).toContain(TAGS.all);
      }
    }
  });

  it('of a foreign setting, or one that changes no public answer, drops nothing', async () => {
    for (const settingCode of ['blog.url_prefix', CODES.BLOCKED_TERMS, CODES.NOTIFY_PENDING, undefined]) {
      const h = harness();
      await h.revalidation.onSettingChanged({ settingCode, salesChannelIds: [], globalValueUpdated: true });
      expect(h.revalidator.revalidate, String(settingCode)).not.toHaveBeenCalled();
    }
  });
});

describe('the settings fingerprint (re-review N-new-6)', () => {
  function pass(stored: string | null, current: Record<string, ChannelReviewSettings>, redis = true) {
    const h = harness();
    const store = { get: vi.fn(async () => stored), set: vi.fn(async () => 'OK') };
    const fingerprint = new SettingsFingerprintPass({
      store: () => (redis ? store : undefined),
      current: async () => current,
      revalidation: h.revalidation,
    });
    return { ...h, store, fingerprint };
  }

  it('is stable for the same settings, whatever the order of the channels', () => {
    expect(settingsFingerprintOf({ a: SETTINGS, b: { ...SETTINGS, pool: 'shared' } })).toBe(
      settingsFingerprintOf({ b: { ...SETTINGS, pool: 'shared' }, a: SETTINGS }),
    );
    expect(settingsFingerprintOf({ a: SETTINGS })).not.toBe(settingsFingerprintOf({ a: { ...SETTINGS, pageSize: 11 } }));
    expect(settingsFingerprintOf({ a: SETTINGS })).toMatch(/^[0-9a-f]{64}$/);
  });

  it('has work when the stored fingerprint is missing or differs, and drops everything then stores the new one', async () => {
    for (const stored of [null, 'stale']) {
      const h = pass(stored, { [CHANNEL]: SETTINGS });
      expect(await h.fingerprint.hasWork(NOW)).toBe(true);
      await h.fingerprint.run(NOW);
      expect(h.revalidator.revalidate).toHaveBeenCalledWith(['product_reviews:all', 'product_reviews:summaries']);
      expect(h.store.set).toHaveBeenCalledWith(PRODUCT_REVIEWS_SETTINGS_FINGERPRINT_KEY, settingsFingerprintOf({ [CHANNEL]: SETTINGS }));
    }
  });

  it('has no work when it matches, and drops nothing', async () => {
    const h = pass(settingsFingerprintOf({ [CHANNEL]: SETTINGS }), { [CHANNEL]: SETTINGS });
    expect(await h.fingerprint.hasWork(NOW)).toBe(false);
  });

  it('has no work without Redis, where it could not remember what it saw', async () => {
    const h = pass(null, { [CHANNEL]: SETTINGS }, false);
    expect(await h.fingerprint.hasWork(NOW)).toBe(false);
    await h.fingerprint.run(NOW);
    expect(h.revalidator.revalidate).not.toHaveBeenCalled();
  });

  it('keys the fingerprint under the module', () => {
    expect(PRODUCT_REVIEWS_SETTINGS_FINGERPRINT_KEY).toBe('product_reviews:maintenance:settings_fingerprint');
  });
});
