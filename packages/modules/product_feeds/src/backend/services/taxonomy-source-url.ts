import { classifyOutboundAddress, type OutboundAddressClass } from '@endora-commerce/platform/http';

/**
 * Egress URL guard — feature 067 / FR-091, research §R23.
 *
 * Pure and I/O-free: a URL string and an IP address string go in, a verdict
 * comes out. DNS resolution belongs to the caller (`taxonomy-source-fetcher.ts`
 * injects it), which is what lets every rule below be exercised without a
 * network, a resolver or a fixture host.
 *
 * These are **safety limits, not operator policy** (FR-091): they are constants
 * and there is deliberately no setting that widens them. An admin screen that
 * could relax an SSRF guard is an SSRF guard with an off switch.
 */

export type TaxonomySourceUrlRefusal =
  | 'malformed'
  | 'scheme'
  | 'credentials'
  | 'fragment'
  | 'host';

export type TaxonomySourceUrlVerdict =
  | { ok: true; url: URL }
  | { ok: false; reason: TaxonomySourceUrlRefusal; detail: string };

/**
 * Scheme / userinfo / fragment / host shape. Applied at settings-write time by
 * `feedTaxonomySourceUrlSchema` **and** again here immediately before every
 * request — including after every redirect — because settings can also be
 * written by a seed, a migration or an overlay, so the request-time check is
 * the one that actually holds.
 */
export function validateTaxonomySourceUrl(raw: string): TaxonomySourceUrlVerdict {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return { ok: false, reason: 'malformed', detail: 'The address could not be parsed.' };
  }

  // `https` only, before and after every redirect. Permitting `http` for
  // "internal" hosts would make the address check argue with itself: an
  // internal mirror behind TLS or a reverse proxy is the supported shape.
  if (url.protocol !== 'https:') {
    return { ok: false, reason: 'scheme', detail: `Scheme "${url.protocol}" is not https.` };
  }
  if (url.username !== '' || url.password !== '') {
    return { ok: false, reason: 'credentials', detail: 'The address carries credentials.' };
  }
  if (url.hash !== '') {
    return { ok: false, reason: 'fragment', detail: 'The address carries a fragment.' };
  }
  if (url.hostname.trim() === '') {
    return { ok: false, reason: 'host', detail: 'The address carries no host.' };
  }
  return { ok: true, url };
}

/**
 * The address rule is the platform's — `classifyOutboundAddress`, the one
 * classification every operator-configured destination is judged by — so this
 * module keeps no copy of it. What stays here is the taxonomy fetcher's own
 * strictness: it never consults the deployment's allow-list
 * (`OUTBOUND_ALLOWED_CIDRS`), because its source is a public file and these
 * limits are not operator policy (FR-091).
 */
export type AddressClass = OutboundAddressClass;

export { classifyOutboundAddress as classifyAddress };

export function isForbiddenAddress(address: string): boolean {
  return classifyOutboundAddress(address) !== 'public';
}
