import { cache } from 'react';
import { headers } from 'next/headers';
import { landingAddress } from '../../app/(catalog)/c/[slug]/[landing]/resolution';
import { RESERVED_TOP_LEVEL_SEGMENTS } from '../../app/reserved-segments';
import { getBlogBySlug } from '../api/blog';
import { getProductBySlug, resolveCategoryKey, resolveProductKey } from '../api/catalog';
import { getCmsPageBySlug, normalizeCmsUrlPath } from '../api/cms';
import { getServerContext } from '../server-context';
import { blogViewAlternates } from '../blog/blog-alternates';
import { blogRouteDecision, readBlogRouting } from '../blog/blog-routing';

/** A page's own path per language code, as the backend built them: language prefix included. */
export type PageLanguagePaths = Readonly<Record<string, string>>;

/**
 * Where the page being rendered lives in each language, for the header's language switcher
 * (issue #2880).
 *
 * Only a page whose address has a key of its own per language is asked for: product, category,
 * filter landing page, blog post or category, content page; and the blog's index and tags, whose
 * prefix differs per language. On every other page the answer is empty and the switcher
 * swaps the language prefix, which is the whole difference there.
 *
 * The header renders before the page and cannot be handed what the page read, so this asks the
 * same readers with the same arguments: within one render the page's own reads are shared, not
 * repeated. It never fails the header: an address that names no page, one that redirects and a
 * failed read are all an empty answer.
 */
export const pageLanguagePaths = cache(async (): Promise<PageLanguagePaths> => {
  try {
    const requestHeaders = await headers();
    const logicalPath = requestHeaders.get('x-pathname');
    if (!logicalPath) return {};
    const { ctx, urlState, modules } = await getServerContext();
    if (urlState.languages.length < 2) return {};
    const segments = segmentsOf(logicalPath);
    const [first, second, third] = segments;
    if (first === undefined) return {};

    if (first === 'c' && second !== undefined && third !== undefined && segments.length === 3) {
      const address = await landingAddress(second, third, ctx, modules);
      if (address.kind !== 'page') return {};
      // A language with no version of the landing page has none of its addresses: the category's own
      // page stands in, where the swapped prefix would lead to "not found".
      return { ...byLanguage(address.category.paths.alternates), ...byLanguage(address.landing.paths.alternates) };
    }

    if (first === 'p' || first === 'c') {
      if (second === undefined || segments.length !== 2) return {};
      if (first === 'c') {
        const category = await resolveCategoryKey(second, ctx);
        return category.kind === 'category' ? byLanguage(category.paths.alternates) : {};
      }
      // The page's own two reads (`resolution.ts`), which it waits for before it sends anything. The
      // metadata's anonymous read would not do: the first byte does not wait for that one.
      const product = await resolveProductKey(second, ctx);
      if (product.kind !== 'product') return {};
      const read = await getProductBySlug(product.productId, ctx, { include: ['content'] });
      return byLanguage(read.paths.alternates);
    }

    if (first !== 'blog' && RESERVED_TOP_LEVEL_SEGMENTS.includes(first)) return {};

    // The blog lives under the operator's own prefix, mapped as the middleware maps it.
    const blog = blogRouteDecision(logicalPath, await readBlogRouting(ctx.salesChannelCode), urlState.current);
    const [blogRoot, entryKey, ...deeper] = blog?.kind === 'rewrite' ? segmentsOf(blog.path) : segments;
    if (blogRoot === 'blog') {
      if (entryKey === undefined) return (await blogViewAlternates('')) ?? {};
      if (entryKey === 'tag' && deeper.length === 1) return (await blogViewAlternates(`/tag/${encodeURIComponent(deeper[0]!)}`)) ?? {};
      if (deeper.length > 0) return {};
      const page = Number.parseInt(new URLSearchParams(requestHeaders.get('x-search') ?? '').get('page') ?? '', 10);
      const entry = await getBlogBySlug(entryKey, ctx, page > 0 ? page : undefined);
      if (!entry || entry.kind === 'redirect') return {};
      return (entry.kind === 'category' ? entry.category : entry.post).alternates?.languages ?? {};
    }

    const content = await getCmsPageBySlug(normalizeCmsUrlPath(segments.join('/')), ctx);
    return Object.fromEntries((content?.alternates ?? []).map(({ language, url }) => [language, url]));
  } catch {
    return {};
  }
});

/**
 * Whether the page being rendered is under the blog, whose lists hold other posts in each language:
 * page 5 of one is another page, or none, in the next (issue #3042). `false` when it cannot be told.
 */
export const pageHasOwnPages = cache(async (): Promise<boolean> => {
  try {
    const logicalPath = (await headers()).get('x-pathname');
    if (!logicalPath) return false;
    const { ctx, urlState } = await getServerContext();
    const blog = blogRouteDecision(logicalPath, await readBlogRouting(ctx.salesChannelCode), urlState.current);
    return segmentsOf(blog?.kind === 'rewrite' ? blog.path : logicalPath)[0] === 'blog';
  } catch {
    return false;
  }
});

function segmentsOf(path: string): string[] {
  return path.split('/').filter((segment) => segment.length > 0).map(decodeURIComponent);
}

function byLanguage(alternates: readonly { languageCode: string; path: string }[]): PageLanguagePaths {
  return Object.fromEntries(alternates.map(({ languageCode, path }) => [languageCode, path]));
}
