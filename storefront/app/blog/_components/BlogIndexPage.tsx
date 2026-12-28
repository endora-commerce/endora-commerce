import type { ReactNode } from 'react';
import type { BlogIndexResponse } from '@endora-commerce/contracts';
import { CategoryTile } from './CategoryTile';
import { Pagination } from './Pagination';
import { PostCard } from './PostCard';
import { tForLocale } from '../../../lib/i18n/messages';

export function BlogIndexPage({
  payload,
  locale,
  timeZone,
}: {
  payload: BlogIndexResponse;
  /** The page language, for the page's own words and the cards' dates. */
  locale: string;
  timeZone: string;
}): ReactNode {
  const t = tForLocale(locale);
  // Feature 171 — the index's page of posts; `latestPosts` from a payload cached before it.
  const posts = payload.posts?.data ?? payload.latestPosts;
  return (
    <div className="space-y-12">
      <header>
        <h1 className="text-4xl font-bold text-fg">{t('content.blog.title')}</h1>
      </header>

      {posts.length > 0 ? (
        <section>
          <h2 className="mb-6 text-2xl font-semibold text-fg">{t('content.blog.latestPosts')}</h2>
          <div className="grid gap-6 md:grid-cols-2 lg:grid-cols-3">
            {posts.map((post) => (
              <PostCard key={post.id} post={post} locale={locale} timeZone={timeZone} />
            ))}
          </div>
          {payload.posts ? (
            <Pagination
              basePath={payload.url ?? `/${payload.urlPrefix}`}
              page={payload.posts.pagination.page}
              totalPages={payload.posts.pagination.totalPages}
              locale={locale}
            />
          ) : null}
        </section>
      ) : (
        <p className="text-subtle">{t('content.blog.noPosts')}</p>
      )}

      {payload.topLevelCategories.length > 0 ? (
        <section>
          <h2 className="mb-6 text-2xl font-semibold text-fg">{t('content.blog.categories')}</h2>
          <div className="grid gap-6 md:grid-cols-2 lg:grid-cols-3">
            {payload.topLevelCategories.map((category) => (
              <CategoryTile key={category.id} category={category} />
            ))}
          </div>
        </section>
      ) : null}
    </div>
  );
}
