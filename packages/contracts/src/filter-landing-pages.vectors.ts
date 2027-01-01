/**
 * Shared vectors of the filter landing page signature — `specs/218-filter-landing-pages/`
 * `contracts/storefront-api.md` §1 and §3, research R-3.
 *
 * Data only, imported by the contracts tests, the backend tests and the storefront tests, so the
 * three sides that compute a signature — the backend writer, the storefront's category route and
 * the import file — cannot drift apart. Imports nothing.
 */

/** One filter of a landing page: an attribute key and the option codes selected for it. */
export interface LandingFilterVectorInput {
  readonly attributeKey: string;
  readonly values: readonly string[];
}

/** A filter set, its canonical form and its signature. */
export interface LandingSignatureVector {
  readonly name: string;
  readonly filters: readonly LandingFilterVectorInput[];
  /** `canonicalLandingFilters(filters)`. */
  readonly canonical: readonly LandingFilterVectorInput[];
  /** `landingFilterSignature(filters)`, which `parseLandingFilters` reads back to `canonical`. */
  readonly signature: string;
}

export const LANDING_SIGNATURE_VECTORS: readonly LandingSignatureVector[] = [
  {
    name: 'one attribute, one value',
    filters: [{ attributeKey: 'brand', values: ['bosch'] }],
    canonical: [{ attributeKey: 'brand', values: ['bosch'] }],
    signature: 'brand=bosch',
  },
  {
    name: 'keys and values sorted by code point',
    filters: [
      { attributeKey: 'voltage', values: ['18v', '12v'] },
      { attributeKey: 'brand', values: ['makita', 'bosch'] },
    ],
    canonical: [
      { attributeKey: 'brand', values: ['bosch', 'makita'] },
      { attributeKey: 'voltage', values: ['12v', '18v'] },
    ],
    signature: 'brand=bosch|makita;voltage=12v|18v',
  },
  {
    name: 'duplicate values and a repeated key collapse',
    filters: [
      { attributeKey: 'brand', values: ['bosch', 'bosch'] },
      { attributeKey: 'brand', values: ['makita'] },
    ],
    canonical: [{ attributeKey: 'brand', values: ['bosch', 'makita'] }],
    signature: 'brand=bosch|makita',
  },
  {
    name: 'empty values and keys left with none are dropped',
    filters: [
      { attributeKey: 'brand', values: ['', 'bosch'] },
      { attributeKey: 'colour', values: [''] },
    ],
    canonical: [{ attributeKey: 'brand', values: ['bosch'] }],
    signature: 'brand=bosch',
  },
  {
    name: 'case is kept: upper and lower case are different values, upper case sorting first',
    filters: [{ attributeKey: 'brand', values: ['bosch', 'Bosch', 'BOSCH'] }],
    canonical: [{ attributeKey: 'brand', values: ['BOSCH', 'Bosch', 'bosch'] }],
    signature: 'brand=BOSCH|Bosch|bosch',
  },
  {
    name: '% ; | = are percent-encoded inside keys and values',
    filters: [
      { attributeKey: 'size=x', values: ['50%', 'a;b', 'c|d', 'e=f'] },
      { attributeKey: 'a;b|c%', values: ['true'] },
    ],
    canonical: [
      { attributeKey: 'a;b|c%', values: ['true'] },
      { attributeKey: 'size=x', values: ['50%', 'a;b', 'c|d', 'e=f'] },
    ],
    signature: 'a%3Bb%7Cc%25=true;size%3Dx=50%25|a%3Bb|c%7Cd|e%3Df',
  },
  {
    name: 'other characters are kept as they are, spaces and diacritics included',
    filters: [{ attributeKey: 'material', values: ['stal nierdzewna', 'żeliwo'] }],
    canonical: [{ attributeKey: 'material', values: ['stal nierdzewna', 'żeliwo'] }],
    signature: 'material=stal nierdzewna|żeliwo',
  },
  {
    name: 'sorting is by code point, not by UTF-16 unit: an astral character sorts after U+FFFD',
    filters: [{ attributeKey: 'symbol', values: ['\u{1F600}', '\uFFFD'] }],
    canonical: [{ attributeKey: 'symbol', values: ['\uFFFD', '\u{1F600}'] }],
    signature: 'symbol=\uFFFD|\u{1F600}',
  },
  {
    name: 'boolean attributes carry true / false',
    filters: [{ attributeKey: 'cordless', values: ['true'] }],
    canonical: [{ attributeKey: 'cordless', values: ['true'] }],
    signature: 'cordless=true',
  },
];

/** Signatures written in another order or spelling that parse to the same canonical set. */
export const LANDING_PARSE_EQUIVALENCE_VECTORS: ReadonlyArray<{ readonly text: string; readonly signature: string }> = [
  { text: 'voltage=18v|12v;brand=makita|bosch', signature: 'brand=bosch|makita;voltage=12v|18v' },
  { text: 'brand=bosch|bosch', signature: 'brand=bosch' },
  { text: 'brand=bosch;brand=makita', signature: 'brand=bosch|makita' },
  { text: 'size%3dx=50%25', signature: 'size%3Dx=50%25' },
];

/** Texts `parseLandingFilters` refuses with `LandingFilterSyntaxError`. */
export const LANDING_PARSE_ERROR_VECTORS: readonly string[] = [
  '',
  'brand',
  '=bosch',
  'brand=',
  'brand=bosch|',
  'brand=|bosch',
  'brand=bosch;',
  ';brand=bosch',
  'brand=bosch;;voltage=18v',
  'brand=bo=sch',
  'brand=50%',
  'brand=50%2',
  'brand=50%41',
  'brand=%ZZ',
];

/**
 * A category request's query and the signature it answers. `query` is the raw query string as the
 * browser sends it; a side decodes it once, the way `URLSearchParams` does, collects the
 * `filter[attr.<key>]` values, and asks `requestLandingSignature`. `null` — the state cannot equal
 * a landing page.
 */
export interface LandingRequestVector {
  readonly name: string;
  readonly query: string;
  readonly signature: string | null;
}

export const LANDING_REQUEST_VECTORS: readonly LandingRequestVector[] = [
  { name: 'one attribute value', query: 'filter%5Battr.brand%5D=bosch', signature: 'brand=bosch' },
  { name: 'brackets unencoded', query: 'filter[attr.brand]=bosch', signature: 'brand=bosch' },
  {
    name: 'order of parameters does not matter',
    query: 'filter[attr.voltage]=18v&filter[attr.brand]=makita&filter[attr.brand]=bosch&filter[attr.voltage]=12v',
    signature: 'brand=bosch|makita;voltage=12v|18v',
  },
  { name: 'a repeated value counts once', query: 'filter[attr.brand]=bosch&filter[attr.brand]=bosch', signature: 'brand=bosch' },
  {
    name: 'chrome parameters are not filters',
    query: 'sort=name_asc&limit=24&view=list&cursor=abc&utm_source=x&gclid=y&filter[attr.brand]=bosch',
    signature: 'brand=bosch',
  },
  { name: 'upper case is a different value, never folded', query: 'filter[attr.brand]=BOSCH', signature: 'brand=BOSCH' },
  { name: 'mixed case likewise', query: 'filter[attr.brand]=Bosch', signature: 'brand=Bosch' },
  { name: 'a %-encoded value decodes once', query: 'filter[attr.brand]=%62osch', signature: 'brand=bosch' },
  { name: 'a +-encoded space decodes once', query: 'filter[attr.material]=stal+nierdzewna', signature: 'material=stal nierdzewna' },
  {
    name: 'a double-encoded value decodes once only, so it stays encoded and matches nothing stored',
    query: 'filter[attr.brand]=%2562osch',
    signature: 'brand=%2562osch',
  },
  { name: 'a value carrying a reserved character', query: 'filter[attr.size]=50%25', signature: 'size=50%25' },
  { name: 'a minimum price bound', query: 'filter[attr.brand]=bosch&minPrice=10', signature: null },
  { name: 'a maximum price bound', query: 'filter[attr.brand]=bosch&maxPrice=100', signature: null },
  { name: 'no attribute filter', query: 'sort=name_asc', signature: null },
  { name: 'an empty filter value only', query: 'filter[attr.brand]=', signature: null },
  {
    name: 'nine values',
    query: 'filter[attr.brand]=a&filter[attr.brand]=b&filter[attr.brand]=c&filter[attr.brand]=d&filter[attr.brand]=e&filter[attr.voltage]=f&filter[attr.voltage]=g&filter[attr.voltage]=h&filter[attr.voltage]=i',
    signature: null,
  },
  {
    name: 'eight values',
    query: 'filter[attr.brand]=a&filter[attr.brand]=b&filter[attr.brand]=c&filter[attr.brand]=d&filter[attr.voltage]=e&filter[attr.voltage]=f&filter[attr.voltage]=g&filter[attr.voltage]=h',
    signature: 'brand=a|b|c|d;voltage=e|f|g|h',
  },
];

/** One half of a landing address's answer: spec 214's category step, or this module's resolve. */
export type LandingRedirectPartVector = 'none' | 'permanent' | 'temporary';

/**
 * Spec 214's `categoryForKey` composed with this module's resolve (research R-2 step 4,
 * `contracts/storefront-api.md` §3): one answer, temporary when either part is temporary.
 */
export const LANDING_REDIRECT_COMPOSITION_VECTORS: ReadonlyArray<{
  readonly category: LandingRedirectPartVector;
  readonly resolve: LandingRedirectPartVector;
  readonly answer: 'render' | 307 | 308;
}> = [
  { category: 'none', resolve: 'none', answer: 'render' },
  { category: 'none', resolve: 'permanent', answer: 308 },
  { category: 'none', resolve: 'temporary', answer: 307 },
  { category: 'permanent', resolve: 'none', answer: 308 },
  { category: 'permanent', resolve: 'permanent', answer: 308 },
  { category: 'permanent', resolve: 'temporary', answer: 307 },
];
