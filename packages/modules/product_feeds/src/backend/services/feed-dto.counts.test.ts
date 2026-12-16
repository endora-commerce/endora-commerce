import { describe, expect, it, vi } from 'vitest';
import type { FeedArtefact } from '../entities/feed-artefact.entity.js';
import type { FeedRun } from '../entities/feed-run.entity.js';
import type { ProductFeed } from '../entities/product-feed.entity.js';
import { toFeedDto, toRunDto, toRunSummary } from './feed-dto.js';
import type { ProductFeedRow } from './product-feed.service.js';

/**
 * `specs/202-product-visibility-rules/` T162 (FR-109, D31) — the recorded counts take the caller's
 * answer as a required argument. `'withheld'` (a restricted administrator) answers every count as
 * `null` and marks the object with `countsWithheld: true`; `'shown'` answers today's object, key
 * for key, with no `countsWithheld` (SC-003).
 */

const FEED_ID = '44444444-4444-4444-8444-444444444444';
const RUN_ID = '77777777-7777-4777-8777-777777777777';
const ARTEFACT_ID = '88888888-8888-4888-8888-888888888888';

function feed(over: Partial<ProductFeed> = {}): ProductFeed {
  return {
    id: FEED_ID,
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
    tokenHash: null,
    tokenSecret: null,
    tokenPrefix: null,
    tokenRotatedAt: null,
    tokenRevokedAt: null,
    nextRunAt: null,
    publishedArtefactId: ARTEFACT_ID,
    currentRunId: null,
    avgRunDurationMs: null,
    version: 3,
    createdAt: new Date('2026-11-01T10:00:00.000Z'),
    updatedAt: new Date('2026-11-02T10:00:00.000Z'),
    ...over,
  } as unknown as ProductFeed;
}

function run(over: Partial<FeedRun> = {}): FeedRun {
  return {
    id: RUN_ID,
    productFeedId: FEED_ID,
    status: 'completed_with_warnings',
    trigger: 'manual',
    triggeredByAdminUserId: null,
    startedAt: new Date('2026-12-01T10:00:00.000Z'),
    finishedAt: new Date('2026-12-01T10:01:00.000Z'),
    consideredCount: 12,
    emittedCount: 9,
    skippedCount: 3,
    warningCount: 2,
    issueOverflow: true,
    durationMs: 60_000,
    failureCode: null,
    failureDetail: null,
    withdrawalReason: null,
    skipReason: null,
    artefactId: ARTEFACT_ID,
    createdAt: new Date('2026-12-01T09:59:00.000Z'),
    ...over,
  } as unknown as FeedRun;
}

function artefact(): FeedArtefact {
  return {
    id: ARTEFACT_ID,
    productFeedId: FEED_ID,
    byteSize: '4096',
    itemCount: 9,
    contentType: 'application/xml',
    producedAt: new Date('2026-12-01T10:01:00.000Z'),
  } as unknown as FeedArtefact;
}

function row(): ProductFeedRow {
  return {
    feed: feed(),
    templateName: 'Google',
    channelCode: 'pl_retail',
    lastRun: run(),
    publishedArtefact: artefact(),
    pinnedPriceBookWarning: null,
  };
}

const feeds = () => ({
  publicUrlFor: vi.fn((_feed: ProductFeed, token: string) => `https://shop.example/f/${token}`),
  revealTokenFor: vi.fn(() => null),
});

describe('toRunSummary — recorded counts (spec 202 FR-109)', () => {
  it("'shown' answers today's summary, key for key, with no countsWithheld", () => {
    const dto = toRunSummary(run(), 'shown');
    expect(Object.keys(dto)).toEqual([
      'id',
      'status',
      'trigger',
      'startedAt',
      'finishedAt',
      'emittedCount',
      'skippedCount',
      'warningCount',
      'failureCode',
      'withdrawalReason',
    ]);
    expect(dto).toMatchObject({ emittedCount: 9, skippedCount: 3, warningCount: 2 });
  });

  it("'withheld' answers every count as null and marks the summary", () => {
    const dto = toRunSummary(run(), 'withheld');
    expect(dto).toMatchObject({ emittedCount: null, skippedCount: null, warningCount: null, countsWithheld: true });
    // Nothing else changes.
    const { emittedCount: _e, skippedCount: _s, warningCount: _w, countsWithheld: _c, ...rest } = dto;
    const { emittedCount: _e2, skippedCount: _s2, warningCount: _w2, ...shown } = toRunSummary(run(), 'shown');
    expect(rest).toEqual(shown);
  });

  it('the caller’s answer is required (type level)', () => {
    // @ts-expect-error — every call site must say whether its caller may see the counts (TM-22).
    expect(() => toRunSummary(run())).not.toThrow();
  });
});

describe('toRunDto — recorded counts (spec 202 FR-109)', () => {
  it("'shown' answers today's run, with no countsWithheld", () => {
    const dto = toRunDto(run(), artefact(), feed(), 'shown');
    expect(dto).toMatchObject({
      consideredCount: 12,
      emittedCount: 9,
      issueOverflow: true,
      artefact: { byteSize: 4096, itemCount: 9, isPublished: true },
    });
    expect(dto).not.toHaveProperty('countsWithheld');
  });

  it("'withheld' answers the run's counts and its file's item count and size as null", () => {
    const dto = toRunDto(run(), artefact(), feed(), 'withheld');
    expect(dto).toMatchObject({
      consideredCount: null,
      emittedCount: null,
      skippedCount: null,
      warningCount: null,
      issueOverflow: null,
      countsWithheld: true,
      artefact: { id: ARTEFACT_ID, byteSize: null, itemCount: null, isPublished: true },
    });
  });

  it("'withheld' answers a skip-threshold failure's detail (it states two counts) as null", () => {
    const failed = run({ status: 'failed', failureCode: 'skip_threshold_exceeded', failureDetail: '3 of 12 items were skipped.' } as Partial<FeedRun>);
    expect(toRunDto(failed, null, feed(), 'withheld')).toMatchObject({ failureCode: 'skip_threshold_exceeded', failureDetail: null });
    expect(toRunDto(failed, null, feed(), 'shown')).toMatchObject({ failureDetail: '3 of 12 items were skipped.' });
  });

  it("'withheld' keeps another failure's detail, which states no count", () => {
    const failed = run({ status: 'failed', failureCode: 'channel_unavailable', failureDetail: 'channel gone' } as Partial<FeedRun>);
    expect(toRunDto(failed, null, feed(), 'withheld')).toMatchObject({ failureDetail: 'channel gone' });
  });

  it('a run with no file answers artefact: null either way', () => {
    expect(toRunDto(run({ artefactId: null } as Partial<FeedRun>), null, feed(), 'withheld')).toMatchObject({ artefact: null });
  });
});

describe('toFeedDto — recorded counts (spec 202 FR-109)', () => {
  it("'shown' answers today's feed, with no countsWithheld", () => {
    const dto = toFeedDto(row(), feeds(), 'live', 'shown');
    expect(dto).toMatchObject({ publishedItemCount: 9, lastRun: { emittedCount: 9 } });
    expect(dto).not.toHaveProperty('countsWithheld');
    expect(dto['lastRun']).not.toHaveProperty('countsWithheld');
  });

  it("'withheld' answers publishedItemCount and the last run's counts as null and marks both", () => {
    const dto = toFeedDto(row(), feeds(), 'masked', 'withheld');
    expect(dto).toMatchObject({
      publishedItemCount: null,
      countsWithheld: true,
      lastRun: { emittedCount: null, skippedCount: null, warningCount: null, countsWithheld: true },
    });
    // The published file's date and id are not counts (spec D31: an open point for the owner).
    expect(dto).toMatchObject({ publishedArtefactId: ARTEFACT_ID, publishedAt: '2026-12-01T10:01:00.000Z' });
  });

  it('the caller’s answer is required (type level)', () => {
    // @ts-expect-error — every call site must say whether its caller may see the counts (TM-22).
    expect(() => toFeedDto(row(), feeds(), 'live')).not.toThrow();
  });
});
