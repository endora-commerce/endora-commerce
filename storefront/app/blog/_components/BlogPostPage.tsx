import type { ReactNode } from 'react';
import type { BlogBySlugPostResponse, ProductSummary } from '@endora-commerce/contracts';
import { Breadcrumbs } from '../../../components/Breadcrumbs';
import { JsonLd } from '../../../lib/seo/JsonLd';
import { BlogPostBody } from './BlogPostBody';
import { RelatedPostsStrip } from './RelatedPostsStrip';
import { RelatedProductsStrip } from './RelatedProductsStrip';
import { TagChipStrip } from './TagChipStrip';
import { AuthorBox } from './AuthorBox';
import type { ProductRatings } from '../../../lib/reviews/product-reviews-read';
import type { ModuleActionPresence } from '../../../lib/module-action-presence';
import { formatDay } from '../../../lib/i18n/moment';

function formatDate(iso: string | null, locale: string, timeZone: string): string | null {
  if (!iso) return null;
  try {
    return formatDay(iso, locale, timeZone);
  } catch {
    return null;
  }
}

export function BlogPostPage({
  payload,
  language,
  locale,
  timeZone,
  relatedProducts,
  salesChannelCode,
  presence,
  ratings = null,
  origin,
}: {
  payload: BlogBySlugPostResponse;
  language: string;
  /** The page language, for the date and the strips' headings (issue #85). */
  locale: string;
  timeZone: string;
  /**
   * The post's related products as this viewer's listing cards, in the post's
   * order (`getBlogRelatedProducts`, issue #590). The payload names them by id
   * only; it carries no card and no price.
   */
  relatedProducts: ProductSummary[];
  /** The active sales channel, for the product cards' browser-side calls. */
  salesChannelCode: string | undefined;
  /** Which action modules are present, for the product cards (issue #672). */
  presence: ModuleActionPresence;
  /** The started read of the related products' averages, `null` while there is none (`startProductRatings`). */
  ratings?: Promise<ProductRatings> | null;
  /** The page's origin (`pageOrigin()`), for the post's and the trail's structured data. */
  origin: string;
}): ReactNode {
  const { post } = payload;
  const date = formatDate(post.publishedAt, locale, timeZone);
  return (
    <article className="mx-auto max-w-4xl space-y-8">
      {/*
        `BlogPosting` — the type `blog/[[...slug]]/seo.ts` declares for the post
        view (`contracts/seo-declarations.md` §3). It is emitted here rather
        than in `page.tsx` because only this branch of that catch-all route is a
        post; the index, a category and a tag are lists and are not one.
      */}
      <JsonLd
        data={{
          '@context': 'https://schema.org',
          '@type': 'BlogPosting',
          headline: post.name,
          url: new URL(post.url ?? post.breadcrumb[post.breadcrumb.length - 1]?.url ?? `/blog/${post.slug}`, origin).toString(),
          ...(post.publishedAt !== null ? { datePublished: post.publishedAt } : {}),
          ...(post.metaDescription !== null ? { description: post.metaDescription } : {}),
          ...(post.tags.length > 0 ? { keywords: post.tags.map((tag) => tag.name).join(', ') } : {}),
          // Feature 171 (US7) — the author, as a person.
          ...(post.author
            ? {
                author: {
                  '@type': 'Person',
                  name: post.author.name,
                  ...(post.author.avatarUrl ? { image: post.author.avatarUrl } : {}),
                },
              }
            : {}),
        }}
      />
      <Breadcrumbs locale={locale} origin={origin} crumbs={post.breadcrumb.map((c) => ({ href: c.url, label: c.name }))} />

      <header className="space-y-3">
        {date ? (
          <time
            dateTime={post.publishedAt ?? undefined}
            className="font-mono text-xs uppercase tracking-wider text-subtle"
          >
            {date}
          </time>
        ) : null}
        <h1 className="text-4xl font-bold leading-tight text-fg">{post.name}</h1>
      </header>

      <div className="prose prose-slate max-w-none">
        <BlogPostBody content={post.content} language={language} />
      </div>

      {post.author ? <AuthorBox author={post.author} locale={locale} /> : null}
      <TagChipStrip tags={post.tags} />
      <RelatedPostsStrip posts={post.relatedPosts} locale={locale} timeZone={timeZone} />
      <RelatedProductsStrip
        products={relatedProducts}
        locale={locale}
        salesChannelCode={salesChannelCode}
        presence={presence}
        ratings={ratings}
      />
    </article>
  );
}
