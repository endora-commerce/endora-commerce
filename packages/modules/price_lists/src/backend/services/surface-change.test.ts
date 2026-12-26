import { describe, expect, it } from 'vitest';
import {
  bookStanding,
  inOneOnly,
  marksOf,
  mergePlan,
  planMarks,
  productsOfSelections,
  targetsForBooks,
  targetsForProducts,
  type SelectingBooks,
  type SurfaceProfileRef,
} from './surface-change.js';

/**
 * Feature 160 (`contracts/price-surface.md` §4, owner ruling 2026-10-23) — the
 * pure half of the targeted refresh: which profiles a change reaches, which
 * products a row set prices, and which marks follow. The database half is
 * `backend/test/integration/price_lists/price-surface-targeted-refresh.test.ts`.
 */
const everyoneCh1: SurfaceProfileRef = { id: 'e1', channelId: 'ch1', currencyCode: 'PLN', bookIds: [] };
const everyoneCh2: SurfaceProfileRef = { id: 'e2', channelId: 'ch2', currencyCode: 'PLN', bookIds: [] };
const everyoneEur: SurfaceProfileRef = { id: 'e3', channelId: 'ch2', currencyCode: 'EUR', bookIds: [] };
const acme: SurfaceProfileRef = { id: 'acme', channelId: 'ch1', currencyCode: 'PLN', bookIds: ['A', 'V'] };
const beta: SurfaceProfileRef = { id: 'beta', channelId: 'ch1', currencyCode: 'PLN', bookIds: ['V'] };
const all = [everyoneCh1, everyoneCh2, everyoneEur, acme, beta];

const none: SelectingBooks = { byProduct: new Map(), any: new Set() };

describe('surface change — targets', () => {
  it('a buyer book reaches the profiles whose vector holds it, at the own level', () => {
    const targets = targetsForBooks(
      [{ bookId: 'A', currencyCode: 'PLN', audienceKind: 'organizations', isSystem: false, channelIds: ['ch1'], live: true }],
      all,
    );
    expect(targets).toEqual({ own: [acme], shared: [] });
  });

  it('an everyone book reaches every profile of its currency on its channels, at the shared level', () => {
    const targets = targetsForBooks(
      [{ bookId: 'E', currencyCode: 'pln ', audienceKind: 'everyone', isSystem: false, channelIds: ['ch1'], live: true }],
      all,
    );
    expect(targets.own).toEqual([]);
    expect(targets.shared.map((p) => p.id).sort()).toEqual(['acme', 'beta', 'e1']);
  });

  it('a base book is channel-independent', () => {
    const targets = targetsForBooks(
      [{ bookId: 'B', currencyCode: 'PLN', audienceKind: 'everyone', isSystem: true, channelIds: [], live: true }],
      all,
    );
    expect(targets.shared.map((p) => p.id).sort()).toEqual(['acme', 'beta', 'e1', 'e2']);
  });

  it('a book that is live neither before nor after reaches nothing; before or after is enough', () => {
    const draft = { bookId: 'A', currencyCode: 'PLN', audienceKind: 'organizations' as const, isSystem: false, channelIds: ['ch1'] };
    expect(targetsForBooks([{ ...draft, live: false }, { ...draft, live: false }], all)).toEqual({ own: [], shared: [] });
    expect(targetsForBooks([{ ...draft, live: true }, { ...draft, live: false }], all).own).toEqual([acme]);
  });

  it('the channel sets before and after are both reached', () => {
    const facts = { bookId: 'E', currencyCode: 'PLN', audienceKind: 'everyone' as const, isSystem: false, live: true };
    const targets = targetsForBooks([{ ...facts, channelIds: ['ch1'] }, { ...facts, channelIds: ['ch2'] }], all);
    expect(targets.shared.map((p) => p.id).sort()).toEqual(['acme', 'beta', 'e1', 'e2']);
  });

  it('a product change reaches every profile, or those of the named currencies', () => {
    expect(targetsForProducts(all).shared).toHaveLength(5);
    expect(targetsForProducts(all, ['eur']).shared).toEqual([everyoneEur]);
  });
});

describe('surface change — products of a row set', () => {
  const inCategory = async (id: string) => (id === 'screws' ? ['p1', 'p2'] : []);

  it('product and variant rows name their product; category rows the products assigned to it', async () => {
    expect(
      await productsOfSelections(
        [
          { productId: 'p9', categoryId: null, attributeKey: null },
          { productId: null, categoryId: 'screws', attributeKey: 'color' },
        ],
        inCategory,
      ),
    ).toEqual(new Set(['p9', 'p1', 'p2']));
  });

  it('an attribute-only or an all-products row concerns every product', async () => {
    expect(await productsOfSelections([{ productId: null, categoryId: null, attributeKey: 'color' }], inCategory)).toBe('all');
    expect(await productsOfSelections([{ productId: null, categoryId: null, attributeKey: null }], inCategory)).toBe('all');
  });
});

describe('surface change — marks', () => {
  it('own targets take every product; an everyone profile every product; a buyer profile only what its books select or it holds', () => {
    const plan = planMarks({
      targets: { own: [acme], shared: [everyoneCh1, beta] },
      products: new Set(['p1', 'p3']),
      selecting: { byProduct: new Map([['p1', new Set(['V'])]]), any: new Set() },
      held: new Map(),
      partialLimit: 100,
    });
    expect(plan.full).toEqual(new Set());
    expect(plan.products).toEqual(
      new Map([
        ['acme', new Set(['p1', 'p3'])],
        ['e1', new Set(['p1', 'p3'])],
        ['beta', new Set(['p1'])],
      ]),
    );
  });

  it('a buyer profile holding a row for the product is marked even when no book selects it any more', () => {
    const plan = planMarks({
      targets: { own: [], shared: [beta] },
      products: new Set(['p3']),
      selecting: none,
      held: new Map([['beta', new Set(['p3'])]]),
      partialLimit: 100,
    });
    expect(plan.products).toEqual(new Map([['beta', new Set(['p3'])]]));
  });

  it('a book that may select anything makes every product relevant to its profiles', () => {
    const plan = planMarks({
      targets: { own: [], shared: [beta] },
      products: new Set(['p7']),
      selecting: { byProduct: new Map(), any: new Set(['V']) },
      held: new Map(),
      partialLimit: 100,
    });
    expect(plan.products).toEqual(new Map([['beta', new Set(['p7'])]]));
  });

  it('every product, or more than the partial limit, rebuilds every target whole', () => {
    const targets = { own: [acme], shared: [everyoneCh1, beta] };
    expect(planMarks({ targets, products: 'all', selecting: none, held: new Map(), partialLimit: 100 }).full).toEqual(
      new Set(['acme', 'e1', 'beta']),
    );
    expect(planMarks({ targets, products: new Set(['a', 'b', 'c']), selecting: none, held: new Map(), partialLimit: 2 }).full).toEqual(
      new Set(['acme', 'e1', 'beta']),
    );
  });

  it('merging keeps the union, and a profile rebuilt whole carries no product marks', () => {
    const merged = mergePlan(
      { full: new Set(), products: new Map([['e1', new Set(['p1'])], ['beta', new Set(['p1'])]]) },
      { full: new Set(['beta']), products: new Map([['e1', new Set(['p2'])]]) },
    );
    expect(merged).toEqual({ full: new Set(['beta']), products: new Map([['e1', new Set(['p1', 'p2'])]]) });
  });
});

describe('surface change — what a change of one book has to mark (issue #3366)', () => {
  const NOW = Date.parse('2026-12-26T12:00:00Z');
  const at = (seconds: number) => new Date(NOW + seconds * 1000);
  const DAY = 86_400;
  const book = (status: string, start: number | null, end: number | null) => ({
    status,
    startsAt: start === null ? null : at(start),
    endsAt: end === null ? null : at(end),
  });

  it.each([
    ['a draft, whatever its dates', book('draft', -DAY, DAY), 'off'],
    ['expired', book('expired', -DAY, -1), 'off'],
    ['scheduled, before its start', book('scheduled', DAY, null), 'off'],
    ['scheduled, its start just ahead', book('scheduled', 30, null), 'unsure'],
    ['scheduled, its start passed and not swept', book('scheduled', -DAY, null), 'unsure'],
    ['active without dates', book('active', null, null), 'on'],
    ['active within its dates', book('active', -DAY, DAY), 'on'],
    ['active since a moment ago', book('active', -30, DAY), 'unsure'],
    ['active, about to end', book('active', -DAY, 30), 'unsure'],
    ['active, its end passed and not swept', book('active', -DAY, -DAY / 2), 'unsure'],
    ['active, its start ahead', book('active', DAY, null), 'unsure'],
  ] as const)('%s', (_what, timing, standing) => {
    expect(bookStanding(timing, NOW)).toBe(standing);
  });

  const later = book('scheduled', DAY, null);
  const on = book('active', -DAY, DAY);
  const late = book('active', -DAY, -60);
  const marks = (before: typeof on, after: typeof on, over: { pricesMoved?: boolean; channelIds?: string[] } = {}) =>
    marksOf({ before, after, pricesMoved: false, channelIds: [], now: NOW, ...over });

  it('marks nothing when the book is out of the order before and after, whatever changed', () => {
    for (const before of [later, book('draft', null, null), book('expired', -DAY, -1)]) {
      expect(marks(before, later, { pricesMoved: true, channelIds: ['ch1'] })).toBe('none');
    }
  });

  it('marks only the channels joined or left while the book stays in force', () => {
    expect(marks(on, book('active', -2 * DAY, 9 * DAY))).toBe('none');
    expect(marks(on, on, { channelIds: ['ch2'] })).toEqual({ channelIds: ['ch2'] });
    expect(marks(on, on, { pricesMoved: true, channelIds: ['ch2'] })).toBeUndefined();
  });

  it('marks everything when the book enters or leaves the order, or it is not certain', () => {
    for (const [before, after] of [
      [later, on],
      [on, later],
      [on, book('draft', -DAY, DAY)],
      [late, on],
      [late, book('draft', null, null)],
      [book('scheduled', -60, null), later],
      [later, book('scheduled', 5, null)],
    ] as const) {
      expect(marks(before, after)).toBeUndefined();
    }
  });

  it('names the channels in one set and not in the other', () => {
    expect(inOneOnly(['a', 'b'], ['b', 'c'])).toEqual(['a', 'c']);
    expect(inOneOnly(['a'], ['a'])).toEqual([]);
  });
});
