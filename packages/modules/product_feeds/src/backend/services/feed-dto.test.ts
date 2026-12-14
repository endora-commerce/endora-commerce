import { describe, expect, it, vi } from 'vitest';
import type { ProductFeed } from '../entities/product-feed.entity.js';
import { toFeedDto, type FeedDtoTokenView } from './feed-dto.js';
import type { ProductFeedRow } from './product-feed.service.js';

/**
 * `specs/202-product-visibility-rules/` T150 (FR-105, D28, TM-22) — the token view takes the
 * caller's answer as a required argument. `'masked'` answers the early-token shape — the public URL
 * built from the prefix and `…`, `urlIsLive: false` — and never decrypts the token, so nothing of the
 * plaintext is held for a restricted caller. `'live'` answers today's working link. A revoked or
 * absent token answers `url: null` whatever the caller.
 */

const PLAINTEXT = 'pf_live_9f3c2a1b7d6e5f40';
const PREFIX = 'pf_live_9f3c';
const ROTATED_AT = new Date('2026-12-01T10:00:00.000Z');
const REVOKED_AT = new Date('2026-12-05T10:00:00.000Z');

function feed(over: Partial<ProductFeed> = {}): ProductFeed {
  return {
    id: '44444444-4444-4444-8444-444444444444',
    name: 'Google PL',
    slug: 'google-pl',
    feedTemplateId: '55555555-5555-4555-8555-555555555555',
    salesChannelId: '66666666-6666-4666-8666-666666666666',
    languageCode: 'pl-PL',
    currencyCode: 'PLN',
    priceListId: null,
    pricePresentation: 'net',
    taxCountry: null,
    selectionRule: { kind: 'all' },
    scheduleCron: null,
    scheduleTimezone: null,
    enabled: true,
    tokenHash: 'hash',
    tokenSecret: 'sealed',
    tokenPrefix: PREFIX,
    tokenRotatedAt: ROTATED_AT,
    tokenRevokedAt: null,
    nextRunAt: null,
    publishedArtefactId: null,
    currentRunId: null,
    avgRunDurationMs: null,
    version: 3,
    createdAt: new Date('2026-11-01T10:00:00.000Z'),
    updatedAt: new Date('2026-11-02T10:00:00.000Z'),
    ...over,
  } as unknown as ProductFeed;
}

function row(f: ProductFeed): ProductFeedRow {
  return { feed: f, templateName: 'Google', channelCode: 'pl_retail', lastRun: null, publishedArtefact: null, pinnedPriceBookWarning: null };
}

function feeds(plaintext: string | null = PLAINTEXT) {
  return {
    publicUrlFor: vi.fn((_feed: ProductFeed, token: string) => `https://shop.example/api/v1/public/product-feeds/${token}`),
    revealTokenFor: vi.fn((_feed: ProductFeed) => plaintext),
  };
}

const tokenOf = (dto: Record<string, unknown>) => dto['token'] as FeedDtoTokenView;

describe('toFeedDto — the token view (spec 202 FR-105)', () => {
  it("'masked' on a live, recoverable token answers the early-token shape and never decrypts", () => {
    const service = feeds();
    const dto = toFeedDto(row(feed()), service, 'masked', 'shown');
    expect(tokenOf(dto)).toEqual({
      prefix: PREFIX,
      rotatedAt: ROTATED_AT.toISOString(),
      revokedAt: null,
      url: `https://shop.example/api/v1/public/product-feeds/${PREFIX}…`,
      urlIsLive: false,
    });
    expect(service.revealTokenFor).not.toHaveBeenCalled();
    expect(JSON.stringify(dto)).not.toContain(PLAINTEXT);
  });

  it("'live' answers today's working link", () => {
    const service = feeds();
    const dto = toFeedDto(row(feed()), service, 'live', 'shown');
    expect(tokenOf(dto)).toEqual({
      prefix: PREFIX,
      rotatedAt: ROTATED_AT.toISOString(),
      revokedAt: null,
      url: `https://shop.example/api/v1/public/product-feeds/${PLAINTEXT}`,
      urlIsLive: true,
    });
    expect(service.revealTokenFor).toHaveBeenCalledTimes(1);
  });

  it("'live' on a token that is not recoverable answers the masked form, as today (pin)", () => {
    const dto = toFeedDto(row(feed()), feeds(null), 'live', 'shown');
    expect(tokenOf(dto).url).toBe(`https://shop.example/api/v1/public/product-feeds/${PREFIX}…`);
    expect(tokenOf(dto).urlIsLive).toBe(false);
  });

  it.each(['live', 'masked'] as const)("a revoked token answers url null for '%s' (pin)", (link) => {
    const service = feeds();
    const dto = toFeedDto(row(feed({ tokenRevokedAt: REVOKED_AT })), service, link, 'shown');
    expect(tokenOf(dto)).toEqual({
      prefix: PREFIX,
      rotatedAt: ROTATED_AT.toISOString(),
      revokedAt: REVOKED_AT.toISOString(),
      url: null,
      urlIsLive: false,
    });
    expect(service.revealTokenFor).not.toHaveBeenCalled();
  });

  it.each(['live', 'masked'] as const)("a token with no prefix answers url null for '%s' (pin)", (link) => {
    const service = feeds();
    const dto = toFeedDto(row(feed({ tokenPrefix: null })), service, link, 'shown');
    expect(tokenOf(dto).url).toBeNull();
    expect(tokenOf(dto).urlIsLive).toBe(false);
    expect(tokenOf(dto).prefix).toBeNull();
    expect(service.revealTokenFor).not.toHaveBeenCalled();
  });

  it('an absent token answers url null for both (pin)', () => {
    for (const link of ['live', 'masked'] as const) {
      const dto = toFeedDto(row(feed({ tokenHash: null, tokenPrefix: null, tokenRotatedAt: null })), feeds(), link, 'shown');
      expect(tokenOf(dto)).toEqual({ prefix: null, rotatedAt: null, revokedAt: null, url: null, urlIsLive: false });
    }
  });

  it('every other field is the same for both answers', () => {
    const live = toFeedDto(row(feed()), feeds(), 'live', 'shown');
    const masked = toFeedDto(row(feed()), feeds(), 'masked', 'shown');
    const { token: _live, ...liveRest } = live;
    const { token: _masked, ...maskedRest } = masked;
    expect(maskedRest).toEqual(liveRest);
  });

  it('the caller’s answer is required (type level)', () => {
    // @ts-expect-error — every call site must say which link its caller may see (TM-22).
    expect(() => toFeedDto(row(feed()), feeds())).not.toThrow();
  });
});
