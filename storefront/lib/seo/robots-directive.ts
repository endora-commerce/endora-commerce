/**
 * A channel's default robots policy → what a response carries
 * (`specs/144-seo-search-engine-robots/contracts/crawler-policy.md` §6).
 *
 * The pure half of what `middleware.ts` and `app/layout.tsx` do with the
 * policy, kept here so that it can be tested without a booted storefront — the
 * arrangement `lib/service-unavailable.ts` already has with the reachability
 * gate.
 *
 * ## The default only ever adds
 *
 * Every function here emits `noindex`, `nofollow`, both, or nothing. There is
 * no input that produces `index` or `follow`, so the default cannot loosen what
 * a page declares for itself: the page's own `<meta name="robots">` is never
 * read, replaced or suppressed, and a search engine reading several robots
 * directives for one address applies the most restrictive of them. For the
 * policy every untouched instance has — index and follow — nothing is emitted
 * at all, which is what keeps such an instance's responses identical to what
 * they were before this existed.
 */

import type { ListingRobotsPolicy, RobotsPolicyRead } from './crawler-policy';

/** The three directives a default can add. */
export type RobotsDirective = 'noindex' | 'nofollow' | 'noindex, nofollow';

const DIRECTIVES: ReadonlySet<string> = new Set<RobotsDirective>([
  'noindex',
  'nofollow',
  'noindex, nofollow',
]);

/** The response header every covered path carries when the policy restricts something. */
export const ROBOTS_RESPONSE_HEADER = 'X-Robots-Tag';

/**
 * The request header the middleware hands the directive to the render in.
 *
 * Trusted by the root layout **only because the middleware writes or deletes it
 * on every request it handles** — see {@link forwardRobotsDefault}.
 */
export const ROBOTS_DEFAULT_REQUEST_HEADER = 'x-robots-default';

/**
 * The directive a read of the policy asks for, or `null` for none.
 *
 * "No policy" and "the policy could not be read and none was ever known" are
 * the same here on purpose (FR-017): a page is never failed, and never
 * restricted, on the strength of a question that went unanswered.
 */
export function robotsDirective(read: RobotsPolicyRead): RobotsDirective | null {
  if (read.kind !== 'value') return null;
  const { index, follow } = read.value;
  if (!index && !follow) return 'noindex, nofollow';
  if (!index) return 'noindex';
  if (!follow) return 'nofollow';
  return null;
}

/**
 * Put the directive on a response. Sets nothing, and removes nothing, when
 * there is none.
 *
 * `set`, not `append`: the header states this channel's default once. A second
 * value beside it would be read as a second directive.
 */
export function stampRobotsResponse(headers: Headers, directive: RobotsDirective | null): void {
  if (directive !== null) headers.set(ROBOTS_RESPONSE_HEADER, directive);
}

/**
 * Hand the directive to the render — or make sure nothing is handed to it.
 *
 * The delete is the half that matters. The header arrives from the network like
 * any other, so a request can carry one; overwriting or deleting it on every
 * request is what stops a client from choosing what the layout renders.
 */
export function forwardRobotsDefault(headers: Headers, directive: RobotsDirective | null): void {
  if (directive === null) headers.delete(ROBOTS_DEFAULT_REQUEST_HEADER);
  else headers.set(ROBOTS_DEFAULT_REQUEST_HEADER, directive);
}

/**
 * What the root layout renders from the request header: one of the three
 * directives, or `null`.
 *
 * The middleware already guarantees the header's origin. This guarantees its
 * content independently, so the layout can only ever render one of three known
 * strings whatever reaches it.
 */
export function robotsDirectiveFromHeader(value: string | null | undefined): RobotsDirective | null {
  return typeof value === 'string' && DIRECTIVES.has(value) ? (value as RobotsDirective) : null;
}

/**
 * The request header the middleware hands the channel's rule for filtered listings to the render in
 * (`specs/218-filter-landing-pages/contracts/seo-listing-robots.md` §4): from how many filters a
 * category or catalogue listing is `noindex, follow`. Absent: no such rule.
 */
export const FILTERED_LISTINGS_REQUEST_HEADER = 'x-robots-filtered-listings';

/**
 * Hand the rule to the render, or make sure nothing is handed to it: written **or deleted** on every
 * request, as {@link forwardRobotsDefault} does, so a client never chooses it.
 */
export function forwardListingPolicy(headers: Headers, read: RobotsPolicyRead): void {
  const count = read.kind === 'value' ? (read.value.listings?.noindexFromFilterCount ?? null) : null;
  if (count === null) headers.delete(FILTERED_LISTINGS_REQUEST_HEADER);
  else headers.set(FILTERED_LISTINGS_REQUEST_HEADER, String(count));
}

/** The rule a listing's render reads back; `undefined` for anything but a whole number from 1. */
export function listingPolicyFromHeaders(get: (name: string) => string | null): ListingRobotsPolicy | undefined {
  const value = get(FILTERED_LISTINGS_REQUEST_HEADER);
  if (value === null || !/^[1-9][0-9]{0,8}$/.test(value)) return undefined;
  return { noindexFromFilterCount: Number(value) };
}

/** Whether `pathname` is a document rather than a file: the contracts' own, shared with the backend's redirect checks (issue #2707). */
export { isStorefrontDocumentPath as isDocumentPath } from '@endora-commerce/contracts/storefront-locale-path';
