import { describe, expect, it } from 'vitest';
import {
  SEARCH_INDEX_PRODUCTS_SYNCED_EVENT,
  SearchIndexProductsSyncedEventSchema,
} from './search.js';

/**
 * `search.index.products_synced` (`specs/202-product-visibility-rules/` contracts/events-and-errors.md
 * §1a, research R-22 item 8) — the drain's announcement that the index caught up on the channels a
 * product membership change named. Ids and a count only: a consumer reads the channel ids as a hint.
 */
describe('SearchIndexProductsSyncedEventSchema', () => {
  const valid = {
    eventId: 'evt-1',
    occurredAt: '2026-11-30T10:00:00.000Z',
    channelIds: ['3f9c2d4e-8b1a-4c2d-9e7f-1a2b3c4d5e6f'],
    productCount: 500,
  };

  it('is named search.index.products_synced', () => {
    expect(SEARCH_INDEX_PRODUCTS_SYNCED_EVENT).toBe('search.index.products_synced');
  });

  it('accepts channel ids and a product count', () => {
    expect(SearchIndexProductsSyncedEventSchema.parse(valid)).toEqual(valid);
  });

  it('refuses an announcement naming no channel — a stretch without a membership change announces nothing', () => {
    expect(SearchIndexProductsSyncedEventSchema.safeParse({ ...valid, channelIds: [] }).success).toBe(false);
  });

  it('refuses a channel id that is not a uuid', () => {
    expect(SearchIndexProductsSyncedEventSchema.safeParse({ ...valid, channelIds: ['default'] }).success).toBe(false);
  });

  it('refuses a negative or fractional product count', () => {
    expect(SearchIndexProductsSyncedEventSchema.safeParse({ ...valid, productCount: -1 }).success).toBe(false);
    expect(SearchIndexProductsSyncedEventSchema.safeParse({ ...valid, productCount: 1.5 }).success).toBe(false);
  });

  it('refuses an occurredAt that is not an ISO timestamp', () => {
    expect(SearchIndexProductsSyncedEventSchema.safeParse({ ...valid, occurredAt: 'yesterday' }).success).toBe(false);
  });
});
