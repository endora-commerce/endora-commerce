import type { Metadata } from 'next';
import { routeSegment } from '../../../lib/route-segment';
import { withoutRedirectedAlternates } from '../../../lib/seo/hreflang-redirects';
import type { ReactNode } from 'react';
import { permanentRedirect } from 'next/navigation';
import type { BlogAlternates } from '@endora-commerce/contracts';
import { BlogIndexPage } from '../_components/BlogIndexPage';
import { BlogCategoryPage } from '../_components/BlogCategoryPage';
import { BlogPostPage } from '../_components/BlogPostPage';
import { BlogTagPage } from '../_components/BlogTagPage';
import {
  getBlogBySlug,
  getBlogIndex,
  getBlogRelatedProducts,
  getBlogTagByCode,
} from '../../../lib/api/blog';
import { PageLanguagePathsMarker } from '../../../components/PageLanguagePathsMarker';
import { pageLanguagePaths } from '../../../lib/i18n/page-languages';
import { getServerContext } from '../../../lib/server-context';
import { notFoundOrRedirect } from '../../../lib/redirects/lazy-resolve';
import { moduleActionPresence } from '../../../lib/module-action-presence';
import { blogViewAlternates } from '../../../lib/blog/blog-alternates';
import { listingPageHeadFields } from '../../../lib/catalog/listing-page';
import { canonicalPath } from '../../../lib/seo/route-seo';
import { seo } from './seo';
import { localizedAlternates } from '../../../lib/i18n/navigation';
import { stripLocalePrefix } from '../../../lib/i18n/locale-path';
import { format } from '../../../lib/i18n/format';
import { tForLocale } from '../../../lib/i18n/messages';
import { pageOrigin } from '../../../lib/seo/page-origin';

interface PageProps {
  params: Promise<{ slug?: string[] }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

/**
 * Feature 171 (FR-014) — a page number past the last page of a list is a 404 on the
 * index, a category and a tag alike; page 1 of an empty list is the list's own page.
 */
function pastLastPage(pagination: { page: number; totalPages: number } | undefined): boolean {
  return pagination !== undefined && pagination.page > 1 && pagination.page > pagination.totalPages;
}

function readPage(searchParams: Record<string, string | string[] | undefined>): number | undefined {
  const raw = searchParams['page'];
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (!value) return undefined;
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
}

/**
 * Feature 171 — a view's logical path under the operator's blog prefix: the URL the
 * backend composed (`blogPath`) without its language prefix, so `localizedAlternates`
 * adds each language's own. The route's path serves a payload cached before the
 * backend composed one.
 */
async function logicalPathOf(
  url: string | undefined,
  slug: string[] | undefined,
  page: number | undefined,
): Promise<string> {
  // OR-5 — page 2 on of a list is its own canonical page.
  const query = page !== undefined && page > 1 ? `?page=${page}` : '';
  if (url === undefined) return `${canonicalPath(seo.route, slug ? { slug } : {})}${query}`;
  const { urlState } = await getServerContext();
  return `${urlState ? stripLocalePrefix(url, urlState) : url}${query}`;
}

/**
 * Feature 171 (US4, FR-034) — a post's or category's canonical and `hreflang` links
 * are the paths the backend composed per language: its key under each language's
 * blog prefix. A payload cached before them falls back to one logical path with the
 * language prefix swapped. Page 2 on of a category names no other language, as in
 * `viewAlternates`.
 */
async function entryAlternates(
  url: string | undefined,
  alternates: BlogAlternates | undefined,
  slug: string[],
  page: number | undefined,
): Promise<{ canonical: string; languages?: Record<string, string> }> {
  if (url === undefined || alternates === undefined) {
    return localizedAlternates(await logicalPathOf(url, slug, page));
  }
  if (page !== undefined && page > 1) return { canonical: `${url}?page=${page}` };
  // Issue #3041 — no language at an address a public URL redirect rule covers.
  const languages = await withoutRedirectedAlternates({
    ...alternates.languages,
    ...(alternates.xDefault !== null ? { 'x-default': alternates.xDefault } : {}),
  });
  return { canonical: url, ...(languages ? { languages } : {}) };
}

/**
 * The index's or a tag's canonical and `hreflang` links: the view under each language's
 * own blog prefix. Page 2 on names no other language: the lists of two languages do not
 * hold the same posts, so their pages with one number are not versions of each other.
 */
async function viewAlternates(
  url: string | undefined,
  slug: string[] | undefined,
  page: number | undefined,
): Promise<{ canonical: string; languages?: Record<string, string> }> {
  const { canonical, languages } = await localizedAlternates(await logicalPathOf(url, slug, page));
  if (page !== undefined && page > 1) return { canonical };
  const own = await blogViewAlternates(slug ? `/${slug.map(encodeURIComponent).join('/')}` : '');
  // Issue #3041 — `localizedAlternates` already filtered its own; the blog's per-language view is filtered here.
  const byLanguage = own !== undefined && own !== null ? await withoutRedirectedAlternates(own) : languages;
  return { canonical, ...(byLanguage ? { languages: byLanguage } : {}) };
}

/**
 * A list's title and description, with the number of its page from page 2 on, so no two pages share
 * one (`specs/221-numbered-pagination/`, FR-023). A list that gives no description (`undefined`)
 * shows the layout's, which page 2 on has to name to number it; `null` is a list with none.
 */
function listHead(title: string, description: string | null | undefined, page: number | undefined, t: ReturnType<typeof tForLocale>): Pick<Metadata, 'title' | 'description'> {
  if (page === undefined || page < 2) return { title, ...(description === undefined ? {} : { description }) };
  return listingPageHeadFields({ title, description: description === undefined ? t('chrome.layout.description') : description }, page, t);
}

export async function generateMetadata({ params, searchParams }: PageProps): Promise<Metadata> {
  const slug = (await params).slug?.map(routeSegment);
  const sp = await searchParams;
  const { ctx, locale } = await getServerContext();
  const t = tForLocale(locale);

  // Indexable (`specs/098-storefront-ssr-seo-a11y-suite/`, FR-010/FR-012).
  // One route file serves four views, so the canonical is composed from the
  // resolved segments rather than declared once; a view that does not resolve
  // is `noindex`, because `page.tsx` answers it with `notFound()`.
  if (!slug || slug.length === 0) {
    const payload = await getBlogIndex(ctx, readPage(sp));
    if (!payload) return { title: t('content.notFound.title'), robots: { index: false, follow: false } };
    const alternates = await viewAlternates(payload.url, undefined, readPage(sp));
    return { ...listHead(t('content.blog.title'), undefined, readPage(sp), t), alternates: { ...alternates, canonical: alternates.canonical } };
  }

  if (slug[0] === 'tag' && slug.length === 2) {
    const payload = await getBlogTagByCode(slug[1] as string, ctx, readPage(sp));
    if (!payload) return { title: t('content.notFound.title'), robots: { index: false, follow: false } };
    const alternates = await viewAlternates(payload.tag.url, slug, readPage(sp));

    return {
      ...listHead(format(t('content.blog.tagTitle'), { tag: payload.tag.name }), undefined, readPage(sp), t),
      alternates: { ...alternates, canonical: alternates.canonical },
    };
  }

  if (slug.length === 1) {
    const payload = await getBlogBySlug(slug[0] as string, ctx, readPage(sp));
    if (!payload) return { title: t('content.notFound.title'), robots: { index: false, follow: false } };
    // A former key: the page answers a redirect, and is no page of its own.
    if (payload.kind === 'redirect') return { robots: { index: false, follow: false } };
    if (payload.kind === 'category') {
      const alternates = await entryAlternates(payload.category.url, payload.category.alternates, slug, readPage(sp));

      return {
        ...listHead(
          payload.category.metaTitle ?? format(t('content.blog.categoryTitle'), { category: payload.category.name }),
          payload.category.metaDescription ?? null,
          readPage(sp),
          t,
        ),
        keywords: payload.category.metaKeywords ?? undefined,
        alternates: { ...alternates, canonical: alternates.canonical },
      };
    }
    const alternates = await entryAlternates(payload.post.url, payload.post.alternates, slug, undefined);

    return {
      title: payload.post.metaTitle ?? payload.post.name,
      // `null`: an entry has its own description or none, never the layout's (issue #2955).
      description: payload.post.metaDescription ?? null,
      keywords: payload.post.metaKeywords ?? undefined,
      alternates: { ...alternates, canonical: alternates.canonical },
    };
  }

  return { title: t('content.notFound.title'), robots: { index: false, follow: false } };
}

export default async function BlogCatchAllPage({
  params,
  searchParams,
}: PageProps): Promise<ReactNode> {
  const slug = (await params).slug?.map(routeSegment);
  const sp = await searchParams;
  const { ctx, locale, modules, timeZone } = await getServerContext();
  const language = ctx.locale ?? locale ?? 'en-US';

  // /blog → index
  if (!slug || slug.length === 0) {
    const payload = await getBlogIndex(ctx, readPage(sp));
    if (!payload) return notFoundOrRedirect();
    if (pastLastPage(payload.posts?.pagination)) return notFoundOrRedirect({ onlyPageNumber: true });
    return <BlogIndexPage payload={payload} locale={locale} timeZone={timeZone} />;
  }

  // /blog/tag/<code> → tag view
  if (slug[0] === 'tag' && slug.length === 2) {
    const payload = await getBlogTagByCode(slug[1] as string, ctx, readPage(sp));
    if (!payload) return notFoundOrRedirect();
    if (pastLastPage(payload.posts.pagination)) return notFoundOrRedirect({ onlyPageNumber: true });
    return <BlogTagPage payload={payload} locale={locale} timeZone={timeZone} origin={(await pageOrigin()).toString()} />;
  }

  // /blog/<slug> → category | post (one slug only at v1)
  if (slug.length === 1) {
    const payload = await getBlogBySlug(slug[0] as string, ctx, readPage(sp));
    if (!payload) return notFoundOrRedirect();
    // Feature 171 — a former key, or a base slug of a language with its own key.
    if (payload.kind === 'redirect') permanentRedirect(payload.path);
    if (payload.kind === 'category') {
      if (pastLastPage(payload.posts.pagination)) return notFoundOrRedirect({ onlyPageNumber: true });
      return (
        <>
          <PageLanguagePathsMarker paths={await pageLanguagePaths()} />
          <BlogCategoryPage payload={payload} locale={locale} timeZone={timeZone} origin={(await pageOrigin()).toString()} />
        </>
      );
    }
    // Issue #590 — the related products are read as the viewer, here, and not
    // in the post payload, which is cached for every visitor.
    const relatedProducts = await getBlogRelatedProducts(payload.post.relatedProductIds, ctx, modules);
    return (
      <>
        <PageLanguagePathsMarker paths={await pageLanguagePaths()} />
        <BlogPostPage
          payload={payload}
          language={language}
          locale={locale}
          timeZone={timeZone}
          relatedProducts={relatedProducts}
          salesChannelCode={ctx.salesChannelCode}
          presence={moduleActionPresence(modules)}
          origin={(await pageOrigin()).toString()}
        />
      </>
    );
  }

  // Spec 213 — a rule only this visitor may follow can still answer the address.
  return notFoundOrRedirect();
}
