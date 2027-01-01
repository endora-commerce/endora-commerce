import { composeLandingRedirect } from '@endora-commerce/contracts/filter-landing-page-signature';
import type { CategoryKeyResolution, StorefrontLandingResolution } from '@endora-commerce/contracts';
import { resolveCategoryKey } from '../../../../../lib/api/catalog';
import { isClosedToVisitor, StorefrontApiError, type RequestContext } from '../../../../../lib/api/client';
import { resolveLandingPage } from '../../../../../lib/api/filter-landing-pages';
import type { ModulePresenceSet } from '../../../../../lib/api/module-presence';
import { isLandingPagePath, type ListingRedirect } from '../../../../../lib/catalog/landing-pages';
import type { ResolvedCategory } from '../resolution';

export type LandingPage = Extract<StorefrontLandingResolution, { kind: 'landing' }>;

/** What a landing address answers. */
export type LandingAddress =
  | { readonly kind: 'page'; readonly category: ResolvedCategory; readonly landing: LandingPage }
  | ({ readonly kind: 'redirect' } & ListingRedirect)
  | { readonly kind: 'missing' };

const MISSING: LandingAddress = { kind: 'missing' };

/**
 * What `/c/<key>/<segment>` is at the request's channel and language
 * (`specs/218-filter-landing-pages/` research R-2): the landing page, **one** redirect to its
 * address, or nothing. A category key that is not the effective one and a segment that is not the
 * page's slug here answer together, temporarily when either part is temporary.
 *
 * With the module off nothing is asked. A read that fails throws: only an answer the backend gave
 * makes an address "not found".
 */
export async function landingAddress(key: string, segment: string, ctx: RequestContext, modules: ModulePresenceSet): Promise<LandingAddress> {
  if (!modules.isPresent('filter_landing_pages')) return MISSING;
  const named = await categoryKey(key, ctx);
  // The redirect names the effective key here, so asking it answers the category itself.
  const category = named?.kind === 'redirect' ? await categoryKey(named.key, ctx) : named;
  if (named === null || category === null || category.kind !== 'category') return MISSING;
  const landing = await resolveLandingPage(category.categoryId, segment, ctx, modules);
  if (landing === null) return MISSING;

  const answer = composeLandingRedirect(
    named.kind === 'redirect' ? { redirect: true, permanent: named.permanent } : { redirect: false },
    landing.kind === 'redirect' ? { redirect: true, permanent: landing.permanent } : { redirect: false },
  );
  if (answer === 'render' && landing.kind === 'landing') return { kind: 'page', category, landing };
  const path = landing.kind === 'redirect' ? landing.path : landing.paths.canonical;
  // Never off the landing pages, whatever a backend answered.
  return isLandingPagePath(path) ? { kind: 'redirect', path, permanent: answer === 308 } : MISSING;
}

/** The category `key` names, where it redirects to, or `null` for a key of none (404, or 414 for one over the length cap). */
async function categoryKey(key: string, ctx: RequestContext): Promise<CategoryKeyResolution | null> {
  try {
    return await resolveCategoryKey(key, ctx);
  } catch (error) {
    if (error instanceof StorefrontApiError && (error.status === 404 || error.status === 414)) return null;
    if (isClosedToVisitor(error, ctx)) return null;
    throw error;
  }
}

/** The page's `hreflang` links, with `x-default` where the default language serves it, or `undefined` for none. */
export function landingAlternateLanguages(paths: LandingPage['paths']): Record<string, string> | undefined {
  if (paths.alternates.length === 0) return undefined;
  return {
    ...Object.fromEntries(paths.alternates.map((alternate) => [alternate.languageCode, alternate.path])),
    ...(paths.xDefault === null ? {} : { 'x-default': paths.xDefault }),
  };
}

/** The listing's narrowing: the page's own filters, never the request's. */
export function landingAttributeFilters(landing: LandingPage): Record<string, string[]> {
  return Object.fromEntries(landing.filters.map((filter) => [filter.attributeKey, [...filter.values]]));
}
