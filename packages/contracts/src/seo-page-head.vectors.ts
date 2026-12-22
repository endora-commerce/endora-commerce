/**
 * Shared vectors for {@link resolvePageHead} — `specs/220-page-robots-canonical/` T001,
 * `contracts/page-head-resolution.md` §2, §3a, §3c and §6.
 *
 * Run by `seo-page-head.test.ts` here and re-run by the storefront's head tests, so the reference
 * storefront and this package cannot disagree about a head. Every expected head is written out
 * literally; nothing here calls the resolver.
 *
 * Data only. It is compiled into `dist` on purpose, so a consumer's test imports it as
 * `@endora-commerce/contracts/seo-page-head.vectors`, and it imports types alone.
 */
import type { PageHead, PageHeadDirectives, PageHeadInput, PageHeadRobots } from './seo-page-head.js';

/** One resolution: `resolvePageHead(input)` must answer `expected`. */
export interface PageHeadVector {
  readonly name: string;
  readonly input: PageHeadInput;
  readonly expected: PageHead;
}

const INDEX_FOLLOW: PageHeadRobots = { index: true, follow: true };
const NOINDEX_FOLLOW: PageHeadRobots = { index: false, follow: true };
const INDEX_NOFOLLOW: PageHeadRobots = { index: true, follow: false };
const NOINDEX_NOFOLLOW: PageHeadRobots = { index: false, follow: false };

// ---------------------------------------------------------------------------
// §3a — a category listing state, every combination of P, F and C
// ---------------------------------------------------------------------------
//
// The channel serves English (its default language, unprefixed), Polish and German; the request is
// in Polish. German is excluded in every row (its own P or C), so the rows that emit alternates show
// `own − X`. Polish is excluded too exactly where its own P is `noindex` or its C is active.

/** S: the Polish listing's own canonical and alternates. */
const CATEGORY_OWN = {
  canonical: '/pl/c/wiertarki',
  languages: { en: '/c/drills', pl: '/pl/c/wiertarki', de: '/de/c/bohrer', 'x-default': '/c/drills' },
} as const;

/** T: the active override target's bare address in Polish. */
const CATEGORY_TARGET = '/pl/c/wiertarki-akumulatorowe';

type CanonicalState = 'none' | 'active' | 'inactive';

function categoryDirectives(robots: PageHeadRobots, canonical: CanonicalState): PageHeadDirectives {
  return {
    robots,
    // An inactive override behaves as *this page*: `seo` answers it exactly as none.
    canonicalPath: canonical === 'active' ? CATEGORY_TARGET : null,
    excludedLanguages: !robots.index || canonical === 'active' ? ['pl', 'de'] : ['de'],
    defaultLanguage: 'en',
  };
}

function categoryRow(row: number, robots: PageHeadRobots, listingNoindex: boolean, canonical: CanonicalState, expected: PageHead): PageHeadVector {
  const p = `${robots.index ? 'index' : 'noindex'}, ${robots.follow ? 'follow' : 'nofollow'}`;
  return {
    name: `§3a row ${String(row)}: P ${p}, F ${listingNoindex ? 'yes' : 'no'}, C ${canonical}`,
    input: { own: CATEGORY_OWN, listingNoindex, directives: categoryDirectives(robots, canonical) },
    expected,
  };
}

const NOINDEX_FOLLOW_HEAD: PageHead = { robots: { index: false, follow: true }, canonical: null, languages: null };
const NOINDEX_NOFOLLOW_HEAD: PageHead = { robots: { index: false, follow: false }, canonical: null, languages: null };

export const PAGE_HEAD_TABLE_VECTORS: readonly PageHeadVector[] = [
  categoryRow(1, NOINDEX_FOLLOW, false, 'none', NOINDEX_FOLLOW_HEAD),
  categoryRow(2, NOINDEX_FOLLOW, false, 'active', NOINDEX_FOLLOW_HEAD),
  categoryRow(3, NOINDEX_FOLLOW, false, 'inactive', NOINDEX_FOLLOW_HEAD),
  categoryRow(4, NOINDEX_FOLLOW, true, 'none', NOINDEX_FOLLOW_HEAD),
  categoryRow(5, NOINDEX_FOLLOW, true, 'active', NOINDEX_FOLLOW_HEAD),
  categoryRow(6, NOINDEX_FOLLOW, true, 'inactive', NOINDEX_FOLLOW_HEAD),
  categoryRow(7, NOINDEX_NOFOLLOW, false, 'none', NOINDEX_NOFOLLOW_HEAD),
  categoryRow(8, NOINDEX_NOFOLLOW, false, 'active', NOINDEX_NOFOLLOW_HEAD),
  categoryRow(9, NOINDEX_NOFOLLOW, false, 'inactive', NOINDEX_NOFOLLOW_HEAD),
  categoryRow(10, NOINDEX_NOFOLLOW, true, 'none', NOINDEX_NOFOLLOW_HEAD),
  categoryRow(11, NOINDEX_NOFOLLOW, true, 'active', NOINDEX_NOFOLLOW_HEAD),
  categoryRow(12, NOINDEX_NOFOLLOW, true, 'inactive', NOINDEX_NOFOLLOW_HEAD),
  categoryRow(13, INDEX_FOLLOW, true, 'none', NOINDEX_FOLLOW_HEAD),
  categoryRow(14, INDEX_FOLLOW, true, 'active', NOINDEX_FOLLOW_HEAD),
  categoryRow(15, INDEX_FOLLOW, true, 'inactive', NOINDEX_FOLLOW_HEAD),
  categoryRow(16, INDEX_NOFOLLOW, true, 'none', NOINDEX_NOFOLLOW_HEAD),
  categoryRow(17, INDEX_NOFOLLOW, true, 'active', NOINDEX_NOFOLLOW_HEAD),
  categoryRow(18, INDEX_NOFOLLOW, true, 'inactive', NOINDEX_NOFOLLOW_HEAD),
  categoryRow(19, INDEX_FOLLOW, false, 'none', {
    robots: null,
    canonical: '/pl/c/wiertarki',
    languages: { en: '/c/drills', pl: '/pl/c/wiertarki', 'x-default': '/c/drills' },
  }),
  categoryRow(20, INDEX_FOLLOW, false, 'active', { robots: null, canonical: '/pl/c/wiertarki-akumulatorowe', languages: null }),
  categoryRow(21, INDEX_FOLLOW, false, 'inactive', {
    robots: null,
    canonical: '/pl/c/wiertarki',
    languages: { en: '/c/drills', pl: '/pl/c/wiertarki', 'x-default': '/c/drills' },
  }),
  categoryRow(22, INDEX_NOFOLLOW, false, 'none', {
    robots: { index: true, follow: false },
    canonical: '/pl/c/wiertarki',
    languages: { en: '/c/drills', pl: '/pl/c/wiertarki', 'x-default': '/c/drills' },
  }),
  categoryRow(23, INDEX_NOFOLLOW, false, 'active', {
    robots: { index: true, follow: false },
    canonical: '/pl/c/wiertarki-akumulatorowe',
    languages: null,
  }),
  categoryRow(24, INDEX_NOFOLLOW, false, 'inactive', {
    robots: { index: true, follow: false },
    canonical: '/pl/c/wiertarki',
    languages: { en: '/c/drills', pl: '/pl/c/wiertarki', 'x-default': '/c/drills' },
  }),
];

// ---------------------------------------------------------------------------
// §3a — every state of a listing reads the category's P and C (FR-015)
// ---------------------------------------------------------------------------

/** S of page 3 of the Polish listing (spec 221: a numbered page is its own canonical). */
const CATEGORY_PAGE_3_OWN = {
  canonical: '/pl/c/wiertarki?page=3',
  languages: { en: '/c/drills?page=3', pl: '/pl/c/wiertarki?page=3', 'x-default': '/c/drills?page=3' },
} as const;

export const PAGE_HEAD_LISTING_STATE_VECTORS: readonly PageHeadVector[] = [
  {
    name: 'category page 3, no directive: its own canonical and alternates',
    input: {
      own: CATEGORY_PAGE_3_OWN,
      directives: { robots: null, canonicalPath: null, excludedLanguages: [], defaultLanguage: 'en' },
    },
    expected: {
      robots: null,
      canonical: '/pl/c/wiertarki?page=3',
      languages: { en: '/c/drills?page=3', pl: '/pl/c/wiertarki?page=3', 'x-default': '/c/drills?page=3' },
    },
  },
  {
    name: 'category page 3, active override: the target, not page 3',
    input: {
      own: CATEGORY_PAGE_3_OWN,
      directives: { robots: null, canonicalPath: '/pl/c/wiertarki-akumulatorowe', excludedLanguages: ['pl'], defaultLanguage: 'en' },
    },
    expected: { robots: null, canonical: '/pl/c/wiertarki-akumulatorowe', languages: null },
  },
  {
    name: 'category page 3, the category noindex: noindex, no canonical',
    input: {
      own: CATEGORY_PAGE_3_OWN,
      directives: { robots: { index: false, follow: true }, canonicalPath: null, excludedLanguages: ['pl'], defaultLanguage: 'en' },
    },
    expected: { robots: { index: false, follow: true }, canonical: null, languages: null },
  },
];

// ---------------------------------------------------------------------------
// §3c — surfaces with no entity (P and C never apply)
// ---------------------------------------------------------------------------

export const PAGE_HEAD_SURFACE_VECTORS: readonly PageHeadVector[] = [
  {
    name: '§3c /search (R)',
    input: { own: { canonical: '/pl/search' }, routeNoindex: true, directives: null },
    expected: { robots: { index: false, follow: true }, canonical: null, languages: null },
  },
  {
    name: '§3c /catalog with a non-blank q (R)',
    input: {
      own: { canonical: '/pl/catalog', languages: { en: '/catalog', pl: '/pl/catalog', 'x-default': '/catalog' } },
      routeNoindex: true,
      directives: null,
    },
    expected: { robots: { index: false, follow: true }, canonical: null, languages: null },
  },
  {
    name: '§3c /catalog over the filter threshold (F)',
    input: {
      own: { canonical: '/pl/catalog', languages: { en: '/catalog', pl: '/pl/catalog', 'x-default': '/catalog' } },
      listingNoindex: true,
      directives: null,
    },
    expected: { robots: { index: false, follow: true }, canonical: null, languages: null },
  },
  {
    name: '§3c /catalog otherwise',
    input: {
      own: { canonical: '/pl/catalog', languages: { en: '/catalog', pl: '/pl/catalog', 'x-default': '/catalog' } },
      directives: null,
    },
    expected: { robots: null, canonical: '/pl/catalog', languages: { en: '/catalog', pl: '/pl/catalog', 'x-default': '/catalog' } },
  },
  {
    name: '§3c / (home), whether or not a CMS page is chosen as home (§3b, FR-018)',
    input: { own: { canonical: '/pl', languages: { en: '/', pl: '/pl', 'x-default': '/' } }, directives: null },
    expected: { robots: null, canonical: '/pl', languages: { en: '/', pl: '/pl', 'x-default': '/' } },
  },
  {
    name: '§3c landing page, an empty version (E)',
    input: {
      own: {
        canonical: '/pl/c/wiertarki/czerwone',
        languages: { en: '/c/drills/red', pl: '/pl/c/wiertarki/czerwone', 'x-default': '/c/drills/red' },
      },
      emptyLanding: true,
      directives: null,
    },
    expected: { robots: { index: false, follow: true }, canonical: null, languages: null },
  },
  {
    name: '§3c landing page, page 1: its bare address',
    input: {
      own: {
        canonical: '/pl/c/wiertarki/czerwone',
        languages: { en: '/c/drills/red', pl: '/pl/c/wiertarki/czerwone', 'x-default': '/c/drills/red' },
      },
      directives: null,
    },
    expected: {
      robots: null,
      canonical: '/pl/c/wiertarki/czerwone',
      languages: { en: '/c/drills/red', pl: '/pl/c/wiertarki/czerwone', 'x-default': '/c/drills/red' },
    },
  },
  {
    // Owner ruling 2026-12-22: page N >= 2 of a landing page is its own canonical, not page 1's.
    name: '§3c landing page, page 3: page 3 own canonical, not page 1',
    input: {
      own: {
        canonical: '/pl/c/wiertarki/czerwone?page=3',
        languages: { en: '/c/drills/red?page=3', pl: '/pl/c/wiertarki/czerwone?page=3', 'x-default': '/c/drills/red?page=3' },
      },
      directives: null,
    },
    expected: {
      robots: null,
      canonical: '/pl/c/wiertarki/czerwone?page=3',
      languages: { en: '/c/drills/red?page=3', pl: '/pl/c/wiertarki/czerwone?page=3', 'x-default': '/c/drills/red?page=3' },
    },
  },
  {
    name: '§3c landing page, page 3 of an empty version (E)',
    input: {
      own: {
        canonical: '/pl/c/wiertarki/czerwone?page=3',
        languages: { en: '/c/drills/red?page=3', pl: '/pl/c/wiertarki/czerwone?page=3', 'x-default': '/c/drills/red?page=3' },
      },
      emptyLanding: true,
      directives: null,
    },
    expected: { robots: { index: false, follow: true }, canonical: null, languages: null },
  },
];

// ---------------------------------------------------------------------------
// §2 — alternates minus the excluded language versions
// ---------------------------------------------------------------------------

/** S of a Polish product page on a channel serving English (default), Polish, German and Czech. */
const PRODUCT_OWN = {
  canonical: '/pl/p/wiertarka-x200',
  languages: {
    en: '/p/drill-x200',
    pl: '/pl/p/wiertarka-x200',
    de: '/de/p/bohrer-x200',
    cs: '/cs/p/vrtacka-x200',
    'x-default': '/p/drill-x200',
  },
} as const;

function productDirectives(excludedLanguages: readonly string[]): PageHeadDirectives {
  return { robots: null, canonicalPath: null, excludedLanguages, defaultLanguage: 'en' };
}

export const PAGE_HEAD_ALTERNATES_VECTORS: readonly PageHeadVector[] = [
  {
    name: '§2 one version excluded: it leaves the alternates',
    input: { own: PRODUCT_OWN, directives: productDirectives(['de']) },
    expected: {
      robots: null,
      canonical: '/pl/p/wiertarka-x200',
      languages: { en: '/p/drill-x200', pl: '/pl/p/wiertarka-x200', cs: '/cs/p/vrtacka-x200', 'x-default': '/p/drill-x200' },
    },
  },
  {
    name: '§2 the default language excluded: no x-default (C-1)',
    input: { own: PRODUCT_OWN, directives: productDirectives(['en']) },
    expected: {
      robots: null,
      canonical: '/pl/p/wiertarka-x200',
      languages: { pl: '/pl/p/wiertarka-x200', de: '/de/p/bohrer-x200', cs: '/cs/p/vrtacka-x200' },
    },
  },
  {
    name: '§2 all but one excluded: the one left stays',
    input: { own: PRODUCT_OWN, directives: productDirectives(['en', 'de', 'cs']) },
    expected: { robots: null, canonical: '/pl/p/wiertarka-x200', languages: { pl: '/pl/p/wiertarka-x200' } },
  },
  {
    name: '§2 nothing but x-default left: no alternates',
    input: {
      own: { canonical: '/pl/p/wiertarka-x200', languages: { de: '/de/p/bohrer-x200', 'x-default': '/p/drill-x200' } },
      directives: productDirectives(['de']),
    },
    expected: { robots: null, canonical: '/pl/p/wiertarka-x200', languages: null },
  },
  {
    name: '§2 nothing excluded: the alternates as they are',
    input: { own: PRODUCT_OWN, directives: productDirectives([]) },
    expected: {
      robots: null,
      canonical: '/pl/p/wiertarka-x200',
      languages: {
        en: '/p/drill-x200',
        pl: '/pl/p/wiertarka-x200',
        de: '/de/p/bohrer-x200',
        cs: '/cs/p/vrtacka-x200',
        'x-default': '/p/drill-x200',
      },
    },
  },
  {
    name: '§2 an excluded language the page has no alternate for: the alternates as they are',
    input: {
      own: { canonical: '/pl/p/wiertarka-x200', languages: { pl: '/pl/p/wiertarka-x200', 'x-default': '/pl/p/wiertarka-x200' } },
      directives: { robots: null, canonicalPath: null, excludedLanguages: ['de'], defaultLanguage: 'pl' },
    },
    expected: {
      robots: null,
      canonical: '/pl/p/wiertarka-x200',
      languages: { pl: '/pl/p/wiertarka-x200', 'x-default': '/pl/p/wiertarka-x200' },
    },
  },
  {
    name: '§2 a page with no alternates of its own keeps none',
    input: { own: { canonical: '/pl/p/wiertarka-x200' }, directives: productDirectives(['de']) },
    expected: { robots: null, canonical: '/pl/p/wiertarka-x200', languages: null },
  },
  {
    name: '§2 Index, follow stored is no page-level directive (C-2)',
    input: {
      own: PRODUCT_OWN,
      directives: { robots: { index: true, follow: true }, canonicalPath: null, excludedLanguages: [], defaultLanguage: 'en' },
    },
    expected: {
      robots: null,
      canonical: '/pl/p/wiertarka-x200',
      languages: {
        en: '/p/drill-x200',
        pl: '/pl/p/wiertarka-x200',
        de: '/de/p/bohrer-x200',
        cs: '/cs/p/vrtacka-x200',
        'x-default': '/p/drill-x200',
      },
    },
  },
  {
    name: '§2 P nofollow with R noindex: noindex, nofollow',
    input: {
      own: PRODUCT_OWN,
      routeNoindex: true,
      directives: { robots: { index: true, follow: false }, canonicalPath: null, excludedLanguages: [], defaultLanguage: 'en' },
    },
    expected: { robots: { index: false, follow: false }, canonical: null, languages: null },
  },
];

// ---------------------------------------------------------------------------
// `directives: null` — today's head, unchanged (FR-013, SC-002)
// ---------------------------------------------------------------------------

export const PAGE_HEAD_IDENTITY_VECTORS: readonly PageHeadVector[] = [
  {
    name: 'directives null: a product page head is unchanged',
    input: { own: PRODUCT_OWN, directives: null },
    expected: {
      robots: null,
      canonical: '/pl/p/wiertarka-x200',
      languages: {
        en: '/p/drill-x200',
        pl: '/pl/p/wiertarka-x200',
        de: '/de/p/bohrer-x200',
        cs: '/cs/p/vrtacka-x200',
        'x-default': '/p/drill-x200',
      },
    },
  },
  {
    name: 'directives null: a CMS page with no alternates of its own',
    input: { own: { canonical: '/pl/o-nas' }, directives: null },
    expected: { robots: null, canonical: '/pl/o-nas', languages: null },
  },
  {
    name: 'directives null: a page whose alternates are only x-default keeps them',
    input: { own: { canonical: '/pl/o-nas', languages: { 'x-default': '/o-nas' } }, directives: null },
    expected: { robots: null, canonical: '/pl/o-nas', languages: { 'x-default': '/o-nas' } },
  },
];

/** Every vector of this file. */
export const PAGE_HEAD_VECTORS: readonly PageHeadVector[] = [
  ...PAGE_HEAD_TABLE_VECTORS,
  ...PAGE_HEAD_LISTING_STATE_VECTORS,
  ...PAGE_HEAD_SURFACE_VECTORS,
  ...PAGE_HEAD_ALTERNATES_VECTORS,
  ...PAGE_HEAD_IDENTITY_VECTORS,
];
