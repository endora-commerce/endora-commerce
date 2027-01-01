// Shared vectors for the robots policy of filtered listings (`specs/218-filter-landing-pages/`
// `contracts/seo-listing-robots.md` §3, SC-008).
//
// This package's tests run them through `listingIsNoindex`; a storefront — the reference one or a
// custom one — runs the same rows through its own listing routes, so that what a crawler is told
// cannot drift from the helper.
//
// Data only. It is compiled into `dist` on purpose, so a consumer's test imports it as
// `@endora-commerce/contracts/seo-listing-robots.vectors`, and it must therefore import nothing a
// consumer's install lacks (no `vitest`).

/** A listing's request state, as its query string spells it. */
export interface ListingRobotsState {
  readonly name: string;
  readonly search: Readonly<Record<string, string | readonly string[]>>;
  /** What `listingFilterCount` answers for it. */
  readonly filterCount: number;
  /** What `listingHasQuery` answers for its `q`. */
  readonly hasQuery: boolean;
}

export const LISTING_ROBOTS_STATES: readonly ListingRobotsState[] = [
  { name: 'no filter', search: {}, filterCount: 0, hasQuery: false },
  { name: 'one value', search: { 'filter[attr.color]': 'red' }, filterCount: 1, hasQuery: false },
  { name: 'two values of one attribute', search: { 'filter[attr.color]': ['red', 'blue'] }, filterCount: 2, hasQuery: false },
  { name: 'one value of each of two attributes', search: { 'filter[attr.color]': 'red', 'filter[attr.size]': 'xl' }, filterCount: 2, hasQuery: false },
  { name: 'three values', search: { 'filter[attr.color]': ['red', 'blue'], 'filter[attr.size]': 'xl' }, filterCount: 3, hasQuery: false },
  { name: 'one value repeated', search: { 'filter[attr.color]': ['red', 'red'] }, filterCount: 1, hasQuery: false },
  { name: 'the same value of two attributes', search: { 'filter[attr.color]': 'red', 'filter[attr.trim]': 'red' }, filterCount: 2, hasQuery: false },
  { name: 'a lower price bound', search: { minPrice: '10' }, filterCount: 1, hasQuery: false },
  { name: 'both price bounds', search: { minPrice: '10', maxPrice: '20' }, filterCount: 1, hasQuery: false },
  { name: 'one value and a price bound', search: { 'filter[attr.color]': 'red', maxPrice: '20' }, filterCount: 2, hasQuery: false },
  { name: 'sort, page size, view and cursor', search: { sort: 'price', limit: '48', view: 'list', cursor: 'abc' }, filterCount: 0, hasQuery: false },
  { name: 'the rating sort', search: { sort: '-rating' }, filterCount: 0, hasQuery: false },
  { name: 'one value with sort, page size, view and cursor', search: { 'filter[attr.color]': 'red', sort: 'price', limit: '48', view: 'list', cursor: 'abc' }, filterCount: 1, hasQuery: false },
  { name: 'two values with a cursor', search: { 'filter[attr.color]': ['red', 'blue'], cursor: 'abc' }, filterCount: 2, hasQuery: false },
  { name: 'an empty query', search: { q: '' }, filterCount: 0, hasQuery: false },
  { name: 'a blank query', search: { q: '   ' }, filterCount: 0, hasQuery: false },
  { name: 'a query', search: { q: 'cordless drill' }, filterCount: 0, hasQuery: true },
  { name: 'a repeated query', search: { q: ['drill', 'saw'] }, filterCount: 0, hasQuery: true },
  { name: 'a query with a filter, a sort and a cursor', search: { q: 'drill', 'filter[attr.color]': 'red', sort: 'price', cursor: 'abc' }, filterCount: 1, hasQuery: true },
];

/** A policy as the storefront holds it; `undefined` is "no policy": the module is off, or the backend older. */
export const LISTING_ROBOTS_POLICIES: ReadonlyArray<{
  readonly name: string;
  readonly policy: { readonly noindexFromFilterCount: number | null } | undefined;
}> = [
  { name: 'two or more filters', policy: { noindexFromFilterCount: 2 } },
  { name: 'never', policy: { noindexFromFilterCount: null } },
  { name: 'no policy', policy: undefined },
];

export interface ListingRobotsVector {
  readonly name: string;
  readonly surface: 'category' | 'catalog';
  readonly state: ListingRobotsState;
  readonly policy: { readonly noindexFromFilterCount: number | null } | undefined;
  /** `true`: `noindex, follow`, no canonical, no language alternates. `false`: the listing's own head. */
  readonly noindex: boolean;
}

/** States that are `noindex` under "two or more filters" on both surfaces, by name. */
const AT_THRESHOLD: ReadonlySet<string> = new Set([
  'two values of one attribute',
  'one value of each of two attributes',
  'three values',
  'the same value of two attributes',
  'one value and a price bound',
  'two values with a cursor',
]);

/** States that are search results on `/catalog`, whatever the policy, by name. */
const SEARCH_RESULTS: ReadonlySet<string> = new Set([
  'a query',
  'a repeated query',
  'a query with a filter, a sort and a cursor',
]);

/** Every surface × policy × state. */
export const LISTING_ROBOTS_VECTORS: readonly ListingRobotsVector[] = (['category', 'catalog'] as const).flatMap((surface) =>
  LISTING_ROBOTS_POLICIES.flatMap(({ name, policy }) =>
    LISTING_ROBOTS_STATES.map((state) => ({
      name: `${surface}, ${name}: ${state.name}`,
      surface,
      state,
      policy,
      noindex:
        (surface === 'catalog' && SEARCH_RESULTS.has(state.name)) ||
        (name === 'two or more filters' && AT_THRESHOLD.has(state.name)),
    })),
  ),
);
