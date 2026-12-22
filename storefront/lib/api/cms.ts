import { CMS_STOREFRONT_CACHE_TAGS } from '@endora-commerce/contracts';
import type {
  CmsPageIndexResponse,
  CmsResolvedBlockByCode,
  CmsResolvedHook,
  CmsResolvedPage,
} from '@endora-commerce/contracts';
import {
  apiGet,
  apiGetForViewer,
  StorefrontApiError,
  type FetchOptions,
  type RequestContext,
} from './client';
import { isModuleDisabled } from './module-absence';

/**
 * Every reader below keeps its answer in the Data Cache for 60 s and tags it
 * from `CMS_STOREFRONT_CACHE_TAGS`. The window is only the fallback: the
 * backend's `cms` module posts the matching tags at `/api/revalidate` when a
 * page, block, template or hook is saved, so an edit is the next request's
 * content. The names are imported, never spelled here — a tag the backend does
 * not also use is one no write will ever drop.
 */

/**
 * The read behind the page, block and hook readers (issue #2776).
 *
 * **First, always, the anonymous read**: `apiGet`, no credential, `revalidate`
 * 60 plus the CMS tags. That is the shared Data Cache entry every visitor and
 * the crawler land on. On a channel open to anonymous visitors it is the only
 * request made, for a signed-in buyer too, exactly as before.
 *
 * **Only when the channel refuses it** with `403 SALES_CHANNEL_SIGN_IN_REQUIRED`
 * (a channel closed to anonymous visitors), and only when the request carries
 * the buyer's session, is the read repeated as the buyer, through
 * `apiGetForViewer`. With a session that call is `cache: 'no-store'` with no
 * `next` options, so the buyer's answer is never stored under, or served from,
 * the URL-keyed entry another visitor's request also computes.
 *
 * Without a session the refusal resolves to `null`. The middleware already
 * sends an anonymous visitor of a closed store to sign in for every document
 * path, so what reaches a reader here is a file-like address (`/logo.png`) or a
 * render whose channel flag could not be read. For both, "no content" (a 404,
 * the answer the same address gets on an open channel) is the right one, and it
 * reveals nothing: the content was never read.
 *
 * `null` also stands for a 404 from either read. Every other error propagates.
 */
async function readCmsRow<T>(
  path: string,
  ctx: RequestContext,
  options: FetchOptions,
): Promise<T | null> {
  try {
    return (await apiGet<{ data: T }>(path, ctx, options)).data;
  } catch (err) {
    if (isNotFound(err)) return null;
    if (!isSignInRequired(err)) throw err;
    if (!ctx.viewerSession) return null;
  }
  try {
    return (await apiGetForViewer<{ data: T }>(path, ctx, options)).data;
  } catch (err) {
    if (isNotFound(err)) return null;
    throw err;
  }
}

function isNotFound(err: unknown): boolean {
  return err instanceof StorefrontApiError && err.status === 404;
}

function isSignInRequired(err: unknown): boolean {
  return err instanceof StorefrontApiError && err.code === 'SALES_CHANNEL_SIGN_IN_REQUIRED';
}

/**
 * Fetch a published CMS block by its code (per the request's sales channel +
 * language). Returns null on 404 so callers can fall back to default content.
 */
export async function getCmsBlockByCode(
  code: string,
  ctx: RequestContext,
): Promise<CmsResolvedBlockByCode | null> {
  const qs = new URLSearchParams({ code });
  if (ctx.locale) qs.set('language', ctx.locale);
  return await readCmsRow<CmsResolvedBlockByCode>(`/api/v1/cms/blocks/by-code?${qs.toString()}`, ctx, {
    revalidate: 60,
    tags: [CMS_STOREFRONT_CACHE_TAGS.blocks, CMS_STOREFRONT_CACHE_TAGS.block(code)],
  });
}

/**
 * A published CMS slug is lowercase (`cmsSlugRe` in `packages/contracts`).
 * A URL bar and a hand-written link may use different casing; normalize before
 * calling the API, so one row is asked for under one key and one cache tag.
 */
export function normalizeCmsUrlPath(path: string): string {
  return path
    .split('/')
    .filter((s) => s.length > 0)
    .map((s) => s.toLowerCase())
    .join('/');
}

/**
 * Fetch a published CMS page by its slug, resolved for the request's sales
 * channel and language
 * (`specs/105-cms-root-page-urls/contracts/cms-page-url.md` §3.1).
 * Returns `null` on 404, so a caller can render a 404 in place of throwing;
 * on a channel closed to anonymous visitors, see `readCmsRow`.
 *
 * This is the only CMS page reader. A `path`-addressed one stood here until
 * feature 105 and called an endpoint no module has ever registered, so every
 * URL under it resolved to a 404 indistinguishable from an empty CMS; §3.2 is
 * why that endpoint is not built rather than that caller repaired.
 */
export async function getCmsPageBySlug(
  slug: string,
  ctx: RequestContext,
): Promise<CmsResolvedPage | null> {
  const canonical = normalizeCmsUrlPath(slug);
  const qs = new URLSearchParams({ slug: canonical });
  if (ctx.locale) qs.set('language', ctx.locale);
  return await readCmsRow<CmsResolvedPage>(`/api/v1/cms/pages/by-slug?${qs.toString()}`, ctx, {
    revalidate: 60,
    tags: [CMS_STOREFRONT_CACHE_TAGS.pages, CMS_STOREFRONT_CACHE_TAGS.page(canonical)],
  });
}

/**
 * Fetch a published CMS hook by its code. `null` when there is none, or when an
 * anonymous visitor is refused by a closed channel (`readCmsRow`).
 */
export async function getCmsHookByCode(
  code: string,
  ctx: RequestContext,
): Promise<CmsResolvedHook | null> {
  const qs = new URLSearchParams({ code });
  if (ctx.locale) qs.set('language', ctx.locale);
  return await readCmsRow<CmsResolvedHook>(`/api/v1/cms/hooks/by-code?${qs.toString()}`, ctx, {
    revalidate: 60,
    tags: [CMS_STOREFRONT_CACHE_TAGS.hooks, CMS_STOREFRONT_CACHE_TAGS.hook(code)],
  });
}

/**
 * The published CMS pages of the request's sales channel, for the sitemap
 * (`specs/105-cms-root-page-urls/` FR-020…FR-022; `contracts/cms-page-url.md`
 * §4.1/§4.3).
 *
 * `null` means the `cms` module is **absent**, and it means nothing else. A
 * switched-off module is a decision the platform made and the shop renders
 * around it: the sitemap then advertises no CMS URL and still serves, which is
 * the correct sitemap rather than a degraded one — the answer `getBlogIndex`
 * already gives. Absence is read from the module's own `MODULE_DISABLED`
 * refusal through `isModuleDisabled`, never from a bare `catch`, which would
 * make a network blip look identical to an operator's withdrawal.
 *
 * Every other error propagates to the caller, which is a sitemap source with a
 * narrow tolerance of its own: a crawler that gets a 500 here is told the shop
 * advertises nothing at all, so a short sitemap is the better answer — but the
 * decision to shorten belongs to the sitemap, not to this reader.
 */
export async function getCmsPageIndex(
  ctx: RequestContext,
): Promise<CmsPageIndexResponse | null> {
  try {
    const res = await apiGet<{ data: CmsPageIndexResponse }>(
      '/api/v1/cms/pages/by-channel',
      ctx,
      // Its own tag, not the every-page one: a block or template save drops
      // every page read, and none of them changes which pages exist.
      { revalidate: 60, tags: [CMS_STOREFRONT_CACHE_TAGS.pageIndex] },
    );
    return res.data;
  } catch (err) {
    if (isModuleDisabled(err)) return null;
    throw err;
  }
}
