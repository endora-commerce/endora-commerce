import { storefrontPagePath, type ChannelUrlFacts } from '@endora-commerce/contracts';

/**
 * Where a landing page version lives (`specs/218-filter-landing-pages/data-model.md` §3, research
 * R-2, ruling OQ-1): `/c/<category effective key at L>/<slug>`, under the channel's language
 * prefix for L. Derived, never stored: the category's logical path comes from
 * `catalogCategoryReadPort.reachableStorefrontPaths`, so a category key change moves every landing
 * address under it with no write here. Pure.
 */

/** The longest slug, in code points (the column and the request schema). */
export const LANDING_SLUG_MAX_CODE_POINTS = 160;

/**
 * The most UTF-16 code units a raw segment may have before it is decoded: each of the 160 code
 * points percent-encoded as four bytes is 12 characters. Longer is no slug, refused without work.
 */
const RAW_SEGMENT_MAX_LENGTH = LANDING_SLUG_MAX_CODE_POINTS * 12;

/** The logical (unprefixed) path of a version: the category's logical path, then the slug. */
export function landingLogicalPath(categoryPath: string, slug: string): string {
  return `${categoryPath}/${encodeURIComponent(slug)}`;
}

/** The storefront path of a version: its logical path under the channel's prefix for `languageCode`. */
export function landingStorefrontPath(categoryPath: string, slug: string, languageCode: string, channel: ChannelUrlFacts): string {
  return storefrontPagePath({ path: landingLogicalPath(categoryPath, slug), languageCode, channel });
}

/** A request's slug segment, decoded once and normalised as slugs are stored (NFC, lower case). */
export interface LandingSegment {
  /** NFC, lower case: comparable with a stored slug. */
  readonly normalised: string;
  /** The decoded segment was already in that form — a different spelling redirects (step 2). */
  readonly wasNormal: boolean;
}

/**
 * The raw path segment, decoded once (`contracts/storefront-api.md` §3). `null` — "not found",
 * with nothing read — for a malformed escape, an empty segment, one holding a `/`, or one over
 * {@link LANDING_SLUG_MAX_CODE_POINTS} code points.
 */
export function parseLandingSegment(raw: string): LandingSegment | null {
  if (raw.length === 0 || raw.length > RAW_SEGMENT_MAX_LENGTH) return null;
  let decoded: string;
  try {
    decoded = decodeURIComponent(raw);
  } catch {
    return null;
  }
  if (decoded.length === 0 || decoded.includes('/') || [...decoded].length > LANDING_SLUG_MAX_CODE_POINTS) return null;
  const normalised = decoded.normalize('NFC').toLowerCase();
  return { normalised, wasNormal: normalised === decoded };
}

/** The same language, whatever the spelling (`pl-PL`, `PL-pl`). */
export function sameLanguage(left: string, right: string): boolean {
  return left.toLowerCase() === right.toLowerCase();
}
