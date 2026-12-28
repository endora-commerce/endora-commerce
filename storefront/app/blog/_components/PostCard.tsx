import type { ReactNode } from 'react';
import type { BlogPostCard } from '@endora-commerce/contracts';
import { LocalizedLink } from '../../../lib/i18n/localized-link';
import { formatDay } from '../../../lib/i18n/moment';

// Feature 171 — the backend composes every blog URL (`blogPath`); the `/blog` fallback only
// serves a payload cached before it did.

function formatDate(iso: string | null, locale: string, timeZone: string): string | null {
  if (!iso) return null;
  try {
    return formatDay(iso, locale, timeZone);
  } catch {
    return null;
  }
}

/** `locale` is the page language: the date is written the way its readers write one. */
export function PostCard({ post, locale, timeZone }: { post: BlogPostCard; locale: string; timeZone: string }): ReactNode {
  const date = formatDate(post.publishedAt, locale, timeZone);
  return (
    <article
      data-test="post-card"
      className="group flex flex-col overflow-hidden rounded-lg border border-line bg-surface transition hover:shadow-lg"
    >
      <LocalizedLink href={post.url ?? `/blog/${post.slug}`} className="block">
        {post.mainImageUrl ? (
          <div className="relative aspect-[16/9] overflow-hidden bg-surface-alt">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={post.mainImageUrl}
              alt=""
              className="h-full w-full object-cover transition group-hover:scale-105"
              loading="lazy"
            />
          </div>
        ) : (
          <div className="flex aspect-[16/9] items-center justify-center bg-surface-alt text-subtle">
            <span className="font-mono text-sm">{post.slug}</span>
          </div>
        )}
        <div className="flex flex-1 flex-col gap-2 p-4">
          {date ? (
            <time
              className="font-mono text-xs uppercase tracking-wider text-subtle"
              dateTime={post.publishedAt ?? undefined}
            >
              {date}
            </time>
          ) : null}
          <h3 className="text-lg font-semibold leading-snug text-fg group-hover:text-accent-text">
            {post.name}
          </h3>
          {post.author ? (
            <p data-test="post-card-author" className="text-xs text-subtle">
              {post.author.name}
            </p>
          ) : null}
          {post.excerpt ? (
            <p className="line-clamp-3 text-sm text-subtle">{post.excerpt}</p>
          ) : null}
        </div>
      </LocalizedLink>
    </article>
  );
}
