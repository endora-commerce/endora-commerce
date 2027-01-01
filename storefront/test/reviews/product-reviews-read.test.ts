import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ModulePresenceSet } from '../../lib/api/module-presence';
import { StorefrontApiError } from '../../lib/api/client';
import { PRODUCT_ID, eligibility, reviewsPage } from './fixtures';

/**
 * `specs/215-product-reviews/` — the reviews are an optional part of a page: absent while the module
 * is, and left out when their read fails or takes too long.
 */
let session: string | null = null;
vi.mock('../../lib/session', () => ({ getSessionCookie: async () => session }));
const reads: Array<{ path: string; options?: { tags?: string[]; revalidate?: number } }> = [];
let answer: (path: string) => unknown;
vi.mock('../../lib/api/client', async (original) => ({
  ...(await original<typeof import('../../lib/api/client')>()),
  apiGet: async (path: string, _ctx: unknown, options: never) => {
    reads.push({ path, options });
    return { data: await answer(path) };
  },
  apiGetForViewer: async (path: string, _ctx: unknown, options: never) => {
    reads.push({ path, options });
    // The API's envelope; `apiGetAuthed` below takes it off itself.
    return { data: await answer(path) };
  },
}));
vi.mock('../../lib/api/mutations', () => ({
  apiGetAuthed: async ({ path }: { path: string }) => {
    reads.push({ path });
    return await answer(path);
  },
  apiMutate: async () => ({ data: null }),
}));
const { startProductReviews, readProductRatings } = await import('../../lib/reviews/product-reviews-read');

const PATH = `/api/v1/product-reviews/products/${PRODUCT_ID}`;
const LISTING = '/api/v1/product-reviews/listing';
/** The listing setting's answer; `answer` serves it for {@link LISTING} unless a test replaces `answer`. */
let listing: () => unknown;
const on: ModulePresenceSet = { isPresent: () => true, presentIds: [], absentIds: [] };
const off: ModulePresenceSet = { isPresent: (id) => id !== 'product_reviews', presentIds: [], absentIds: ['product_reviews'] };
const start = (raw?: string | string[], modules = on) => startProductReviews(PRODUCT_ID, raw, { ctx: {}, modules });

beforeEach(() => {
  session = null;
  reads.length = 0;
  listing = () => ({ listingStars: true });
  answer = (path) => {
    if (path === LISTING) return listing();
    return path.endsWith('/eligibility') ? eligibility() : reviewsPage();
  };
});
afterEach(() => vi.useRealTimers());

describe('the product page’s read', () => {
  it('asks nothing while the module is off', () => {
    expect(start('2', off)).toBeNull();
    expect(reads).toEqual([]);
  });

  it('reads the page the address names, tagged for the backend to drop', async () => {
    const page = reviewsPage();
    answer = () => page;
    expect(await start('2')).toEqual({ page, signedIn: false, eligibility: null });
    expect(reads).toHaveLength(1);
    expect(reads[0]).toMatchObject({ path: `${PATH}?page=2`, options: { tags: [`product_reviews:product:${PRODUCT_ID}`, 'product_reviews:all'] } });
    for (const raw of [undefined, '0', '-1', 'x', ['2', '3']]) await start(raw);
    expect(reads.slice(1).map((read) => read.path)).toEqual(Array(5).fill(`${PATH}?page=1`));
    await start('99999');
    expect(reads.at(6)!.path).toBe(`${PATH}?page=10000`);
  });

  it('shows the last page for an address past the end', async () => {
    answer = (path) => reviewsPage(path.endsWith('page=9') ? { page: 9, reviews: [] } : { page: 3 });
    expect((await start('9'))?.page.page).toBe(3);
  });

  it('asks what a signed-in customer may do, and shows the reviews without it', async () => {
    session = 'cookie';
    expect(await start()).toMatchObject({ signedIn: true, eligibility: { canReview: true } });
    answer = (path) => {
      if (path.endsWith('/eligibility')) throw new StorefrontApiError(500, 'INTERNAL', 'x');
      return reviewsPage();
    };
    expect(await start()).toMatchObject({ signedIn: true, eligibility: null, page: { offered: true } });
  });

  it('takes an answer of another shape for a failed read', async () => {
    const page: Record<string, unknown> = { ...reviewsPage() };
    delete page.summary;
    for (const wrong of [page, { data: reviewsPage() }, null]) {
      answer = () => wrong;
      expect(await start()).toBeNull();
    }
    answer = (path) => (path === LISTING ? listing() : { data: { summaries: {} } });
    expect(await readProductRatings([PRODUCT_ID], { ctx: {}, modules: on })).toEqual({});
    answer = (path) => (path === LISTING ? listing() : { summaries: { [PRODUCT_ID]: { average: 4 } } });
    expect(await readProductRatings([PRODUCT_ID], { ctx: {}, modules: on })).toEqual({});
  });

  it('answers nothing where reviews are not offered, on a failure, and past its own time limit', async () => {
    answer = () => reviewsPage({ offered: false });
    expect(await start()).toBeNull();
    answer = () => {
      throw new StorefrontApiError(404, 'PRODUCT_NOT_FOUND', 'x');
    };
    expect(await start()).toBeNull();
    vi.useFakeTimers();
    answer = () => new Promise(() => {});
    const slow = start();
    await vi.advanceTimersByTimeAsync(3_000);
    expect(await slow).toBeNull();
  });
});

describe('the averages of a listing', () => {
  const ids = (count: number): string[] => Array.from({ length: count }, (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`);
  const summariesOf = (path: string) => ({
    summaries: { [new URL(path, 'http://x').searchParams.get('productIds')!.split(',')[0]!]: { reviewCount: 3, averageRating: 4.5 } },
  });
  const summaryReads = () => reads.filter((read) => read.path.includes('/summaries?'));

  it('are one read per listing page, split where the API takes no more ids', async () => {
    answer = (path) => (path === LISTING ? listing() : summariesOf(path));
    const ratings = await readProductRatings(ids(24), { ctx: {}, modules: on });
    expect(summaryReads()).toHaveLength(1);
    expect(summaryReads()[0]!.options!.tags).toEqual(['product_reviews:summaries', 'product_reviews:all']);
    expect(ratings[ids(1)[0]!]).toEqual({ reviewCount: 3, averageRating: 4.5 });
    reads.length = 0;
    expect(Object.keys(await readProductRatings(ids(96), { ctx: {}, modules: on }))).toHaveLength(2);
    expect(summaryReads().map((read) => read.path.split(',').length)).toEqual([60, 36]);
  });

  it('are none while the module is off, for no products, on a failure and past the time limit', async () => {
    expect(await readProductRatings(ids(2), { ctx: {}, modules: off })).toEqual({});
    expect(await readProductRatings([], { ctx: {}, modules: on })).toEqual({});
    expect(reads).toEqual([]);
    answer = (path) => {
      if (path === LISTING) return listing();
      throw new Error('down');
    };
    expect(await readProductRatings(ids(2), { ctx: {}, modules: on })).toEqual({});
    vi.useFakeTimers();
    answer = (path) => (path === LISTING ? listing() : new Promise(() => {}));
    const slow = readProductRatings(ids(2), { ctx: {}, modules: on });
    await vi.advanceTimersByTimeAsync(500);
    expect(await slow).toEqual({});
  });

  describe('the channel’s **Average on product lists** (#2973)', () => {
    it('is read first, once per channel, tagged for the backend to drop', async () => {
      answer = (path) => (path === LISTING ? listing() : summariesOf(path));
      await readProductRatings(ids(2), { ctx: { salesChannelCode: 'pl_retail' }, modules: on });
      expect(reads.map((read) => read.path)).toEqual([LISTING, `/api/v1/product-reviews/summaries?productIds=${ids(2).join(',')}`]);
      expect(reads[0]!.options).toEqual({ revalidate: 300, tags: ['product_reviews:all', 'channel:pl_retail'] });
      reads.length = 0;
      await readProductRatings(ids(2), { ctx: {}, modules: on });
      expect(reads[0]!.options!.tags).toEqual(['product_reviews:all', 'channel:default']);
    });

    it('off asks for no summaries and answers none', async () => {
      listing = () => ({ listingStars: false });
      answer = (path) => (path === LISTING ? listing() : summariesOf(path));
      expect(await readProductRatings(ids(24), { ctx: {}, modules: on })).toEqual({});
      expect(reads.map((read) => read.path)).toEqual([LISTING]);
    });

    it('on asks for the summaries as before', async () => {
      answer = (path) => (path === LISTING ? listing() : summariesOf(path));
      expect(await readProductRatings(ids(2), { ctx: {}, modules: on })).toEqual({ [ids(1)[0]!]: { reviewCount: 3, averageRating: 4.5 } });
      expect(summaryReads()).toHaveLength(1);
    });

    it('that cannot be read, or answers another shape, still asks for the summaries', async () => {
      for (const failing of [
        () => {
          throw new StorefrontApiError(500, 'INTERNAL', 'x');
        },
        () => ({ listingStars: 'no' }),
        () => null,
      ]) {
        reads.length = 0;
        listing = failing;
        answer = (path) => (path === LISTING ? listing() : summariesOf(path));
        expect(await readProductRatings(ids(2), { ctx: {}, modules: on })).toEqual({ [ids(1)[0]!]: { reviewCount: 3, averageRating: 4.5 } });
        expect(summaryReads()).toHaveLength(1);
      }
    });

    it('is not read while the module is off', async () => {
      expect(await readProductRatings(ids(2), { ctx: {}, modules: off })).toEqual({});
      expect(reads).toEqual([]);
    });

    it('that never answers leaves the list without averages within the one time limit', async () => {
      vi.useFakeTimers();
      listing = () => new Promise(() => {});
      answer = (path) => (path === LISTING ? listing() : summariesOf(path));
      let settled = false;
      const slow = readProductRatings(ids(2), { ctx: {}, modules: on }).finally(() => {
        settled = true;
      });
      await vi.advanceTimersByTimeAsync(499);
      expect(settled).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(settled).toBe(true);
      expect(await slow).toEqual({});
      expect(summaryReads()).toEqual([]);
    });

    it('shares the half second with the summaries: both slow still end at 500 ms', async () => {
      vi.useFakeTimers();
      const after = <T>(ms: number, value: T) => new Promise<T>((resolve) => setTimeout(() => resolve(value), ms));
      listing = () => after(300, { listingStars: true });
      answer = (path) => (path === LISTING ? listing() : after(300, summariesOf(path)));
      let settled = false;
      const slow = readProductRatings(ids(2), { ctx: {}, modules: on }).finally(() => {
        settled = true;
      });
      await vi.advanceTimersByTimeAsync(499);
      // The setting came at 300 ms and the summaries were asked then; they would come at 600 ms.
      expect(summaryReads()).toHaveLength(1);
      expect(settled).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(settled).toBe(true);
      expect(await slow).toEqual({});
    });

    it('fast enough together, both answers are shown', async () => {
      vi.useFakeTimers();
      const after = <T>(ms: number, value: T) => new Promise<T>((resolve) => setTimeout(() => resolve(value), ms));
      listing = () => after(200, { listingStars: true });
      answer = (path) => (path === LISTING ? listing() : after(200, summariesOf(path)));
      const read = readProductRatings(ids(2), { ctx: {}, modules: on });
      await vi.advanceTimersByTimeAsync(400);
      expect(await read).toEqual({ [ids(1)[0]!]: { reviewCount: 3, averageRating: 4.5 } });
    });
  });
});
