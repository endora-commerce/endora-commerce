import { CMS_STOREFRONT_CACHE_TAGS } from '@endora-commerce/contracts';
import type {
  CmsPageIndexEntry,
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

/** How long this process keeps a closed channel's answer: the Data Cache's own window. */
const CLOSED_CHANNEL_TTL_MS = 60_000;
const closedChannelPages = new Map<string, { until: number; pages: readonly CmsPageIndexEntry[] }>();

/**
 * The published pages of the request's sales channel that have one of `slugs`, on the channel or in
 * one of their languages, each with its address in every language it is served in. The answer is the
 * same for everyone the channel admits and names every language, so it is kept once per channel.
 *
 * - **An open channel** (`anonymousAccess`): one Data Cache entry; the backend drops `pageIndex`
 *   whenever a page is saved, published, withdrawn or moved.
 * - **A closed channel** refuses the anonymous read, and a refusal is not cached. It is read as the
 *   buyer, and this process keeps the answer for a minute, so a change shows within that time. Without
 *   a session nothing is read and nothing kept is shown.
 */
export async function getCmsPagesBySlugs(
  slugs: readonly string[],
  ctx: RequestContext,
  anonymousAccess: boolean,
): Promise<readonly CmsPageIndexEntry[]> {
  const path = `/api/v1/cms/pages/by-channel?${new URLSearchParams({ slugs: slugs.join(',') }).toString()}`;
  const read = async (options: FetchOptions) =>
    (await apiGetForViewer<{ data: { pages: CmsPageIndexEntry[] } }>(
      path,
      { salesChannelCode: ctx.salesChannelCode, ...(anonymousAccess ? {} : { viewerSession: ctx.viewerSession }) },
      options,
    )).data.pages;
  if (anonymousAccess) return await read({ revalidate: 60, tags: [CMS_STOREFRONT_CACHE_TAGS.pageIndex] });
  if (!ctx.viewerSession) return [];

  // Only an answer is kept, never a refusal, so the keys are the shop's own channels.
  const key = `${ctx.salesChannelCode ?? ''} ${path}`;
  const kept = closedChannelPages.get(key);
  if (kept && Date.now() < kept.until) return kept.pages;
  const pages = await read({});
  if (ctx.salesChannelCode) closedChannelPages.set(key, { until: Date.now() + CLOSED_CHANNEL_TTL_MS, pages });
  return pages;
}
