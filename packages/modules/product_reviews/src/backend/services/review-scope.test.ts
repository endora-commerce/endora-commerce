import { describe, expect, it, vi } from 'vitest';
import type { z } from 'zod';
import { PRODUCT_REVIEWS_SETTING_CODES as CODES } from '@endora-commerce/contracts';
import { ReviewScope, languageFilterOf, type ReviewScopeDeps } from './review-scope.js';

/**
 * `specs/215-product-reviews/` T038 — which channels a read shows and how a channel is set up
 * (FR-003, FR-030 – FR-032; research R-7, R-8; Principle XII).
 */

const A = '0a000000-0000-4000-8000-00000000000a';
const B = '0b000000-0000-4000-8000-00000000000b';
const C = '0c000000-0000-4000-8000-00000000000c';
const D = '0d000000-0000-4000-8000-00000000000d';

const DEFAULTS: Record<string, unknown> = {
  [CODES.CHANNEL_ENABLED]: true,
  [CODES.SUBMISSION_POLICY]: 'signed_in',
  [CODES.MODERATION_MODE]: 'manual',
  [CODES.CHANNEL_POOL]: 'own',
  [CODES.LANGUAGE_DISPLAY]: 'all',
  [CODES.PAGE_SIZE]: 10,
  [CODES.LISTING_STARS]: true,
  [CODES.VERIFICATION_STATEMENT]: {},
  [CODES.BLOCKED_TERMS]: [],
  [CODES.REQUESTS_ENABLED]: false,
};

/** A settings store: a per-channel value where one is given, else the default — as `settingsReadPort` reads. */
function fakeSettings(perChannel: Record<string, Record<string, unknown>> = {}, global: Record<string, unknown> = {}) {
  const get = vi.fn(async <T>(code: string, channelId: string | null, schema: z.ZodType<T>): Promise<T> => {
    const value =
      channelId !== null && perChannel[channelId] && code in perChannel[channelId]!
        ? perChannel[channelId]![code]
        : code in global
          ? global[code]
          : DEFAULTS[code];
    return schema.parse(value);
  });
  // A mock of a generic function is not itself generic; the cast keeps the spy and the port's type.
  return { get } as unknown as ReviewScopeDeps['settings'] & { get: typeof get };
}

const channels = (...ids: string[]) => ({ listAll: vi.fn(async () => ids.map((id) => ({ id }))) });
const consentSenderStated = vi.fn(async (_channelId: string) => true);

describe('ReviewScope', () => {
  it('reads a channel’s set-up, defaults included', async () => {
    const scope = new ReviewScope({ consentSenderStated, settings: fakeSettings(), channels: channels(A) });
    expect(await scope.channelSettings(A)).toEqual({
      offered: true,
      submissionPolicy: 'signed_in',
      moderationMode: 'manual',
      pool: 'own',
      languageDisplay: 'all',
      pageSize: 10,
      listingStars: true,
      verificationStatement: {},
    });
  });

  it('reads the operator’s statement per channel, and a stored invalid one as none (FR-090, research R-27)', async () => {
    const warn = vi.fn();
    const scope = new ReviewScope({
      consentSenderStated,
      settings: fakeSettings({
        [A]: { [CODES.VERIFICATION_STATEMENT]: { 'pl-PL': 'Sprawdzamy.' } },
        [B]: { [CODES.VERIFICATION_STATEMENT]: { 'pl-PL': 7 } },
      }),
      channels: channels(A, B),
      log: { warn },
    });
    expect((await scope.channelSettings(A)).verificationStatement).toEqual({ 'pl-PL': 'Sprawdzamy.' });
    expect((await scope.channelSettings(B)).verificationStatement).toEqual({});
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('answers a channel that offers no reviews as not offered (FR-003)', async () => {
    const scope = new ReviewScope({
      consentSenderStated,
      settings: fakeSettings({ [A]: { [CODES.CHANNEL_ENABLED]: false } }),
      channels: channels(A),
    });
    expect((await scope.channelSettings(A)).offered).toBe(false);
  });

  it.each([
    [0, 1],
    [-5, 1],
    [1, 1],
    [25, 25],
    [50, 50],
    [51, 50],
    [10_000, 50],
    [7.6, 7],
  ])('clamps a page size of %s to %s', async (stored, expected) => {
    const scope = new ReviewScope({ consentSenderStated, settings: fakeSettings({ [A]: { [CODES.PAGE_SIZE]: stored } }), channels: channels(A) });
    expect((await scope.channelSettings(A)).pageSize).toBe(expected);
  });

  it('an own pool is the request channel alone (FR-031)', async () => {
    const settings = fakeSettings({ [B]: { [CODES.CHANNEL_POOL]: 'shared' }, [C]: { [CODES.CHANNEL_POOL]: 'shared' } });
    const scope = new ReviewScope({ consentSenderStated, settings, channels: channels(A, B, C, D) });
    expect(await scope.poolOf(A)).toEqual([A]);
  });

  it('a shared pool is every shared channel, the request channel always among them', async () => {
    const settings = fakeSettings({
      [A]: { [CODES.CHANNEL_POOL]: 'shared' },
      [B]: { [CODES.CHANNEL_POOL]: 'shared' },
      [D]: { [CODES.CHANNEL_POOL]: 'shared' },
    });
    const scope = new ReviewScope({ consentSenderStated, settings, channels: channels(A, B, C, D) });
    expect((await scope.poolOf(A)).sort()).toEqual([A, B, D].sort());
    expect((await scope.poolOf(B)).sort()).toEqual([A, B, D].sort());
    // An own channel never sees a shared channel's reviews, nor a shared one an own one's.
    expect(await scope.poolOf(C)).toEqual([C]);
  });

  it('a shared request channel is in its pool even when the channel list does not name it', async () => {
    const settings = fakeSettings({ [A]: { [CODES.CHANNEL_POOL]: 'shared' } });
    const scope = new ReviewScope({ consentSenderStated, settings, channels: channels(B) });
    expect(await scope.poolOf(A)).toEqual([A]);
  });

  it('the shared default is every channel when the operator shares every channel', async () => {
    const scope = new ReviewScope({
      consentSenderStated,
      settings: fakeSettings({}, { [CODES.CHANNEL_POOL]: 'shared' }),
      channels: channels(A, B),
    });
    expect((await scope.poolOf(A)).sort()).toEqual([A, B].sort());
  });

  it.each([null, undefined, ''])('refuses a channel of %s before any query (Principle XII)', async (channelId) => {
    const settings = fakeSettings();
    const list = channels(A);
    const scope = new ReviewScope({ consentSenderStated, settings, channels: list });
    await expect(scope.channelSettings(channelId as never)).rejects.toThrow(/channel/);
    await expect(scope.poolOf(channelId as never)).rejects.toThrow(/channel/);
    expect(settings.get).not.toHaveBeenCalled();
    expect(list.listAll).not.toHaveBeenCalled();
  });

  it.each([
    [true, true, true],
    [true, false, false],
    [false, true, false],
  ])('reviews collected: %s, requests on: %s — asks for reviews: %s (FR-060)', async (collected, requests, offered) => {
    const settings = fakeSettings({ [A]: { [CODES.CHANNEL_ENABLED]: collected, [CODES.REQUESTS_ENABLED]: requests } });
    expect(await new ReviewScope({ consentSenderStated, settings, channels: channels(A) }).requestsOffered(A)).toBe(offered);
  });

  it('asks for no reviews from a channel whose sender is not stated, and says that apart from the switch', async () => {
    const settings = fakeSettings({ [A]: { [CODES.REQUESTS_ENABLED]: true }, [B]: { [CODES.REQUESTS_ENABLED]: true } });
    const scope = new ReviewScope({ settings, channels: channels(A, B), consentSenderStated: async (id) => id === B });
    expect(await scope.requestsOffered(A)).toBe(false);
    expect(await scope.requestsSwitchedOn(A)).toBe(true);
    expect(await scope.requestsOffered(B)).toBe(true);
  });

  it('reads the blocked terms platform-wide', async () => {
    const settings = fakeSettings({}, { [CODES.BLOCKED_TERMS]: ['scam', 'Głupi'] });
    const scope = new ReviewScope({ consentSenderStated, settings, channels: channels(A) });
    expect(await scope.blockedTerms()).toEqual(['scam', 'Głupi']);
    expect(settings.get).toHaveBeenCalledWith(CODES.BLOCKED_TERMS, null, expect.anything());
  });
});

describe('languageFilterOf (FR-032, research R-8)', () => {
  it('shows every language under `all`', () => {
    expect(languageFilterOf('all', 'pl-PL')).toBeNull();
  });

  it('shows the page language under `page_language`, matched by primary language', () => {
    expect(languageFilterOf('page_language', 'pl-PL')).toBe('pl');
    expect(languageFilterOf('page_language', 'EN-us')).toBe('en');
  });
});
