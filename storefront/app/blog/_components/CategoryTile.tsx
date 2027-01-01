import type { ReactNode } from 'react';
import type { BlogCategoryTile } from '@endora-commerce/contracts';
import { LocalizedLink } from '../../../lib/i18n/localized-link';

// Feature 171 — the backend composes every blog URL (`blogPath`); the `/blog` fallback only
// serves a payload cached before it did.

export function CategoryTile({ category }: { category: BlogCategoryTile }): ReactNode {
  return (
    <LocalizedLink
      href={category.url ?? `/blog/${category.slug}`}
      data-test="category-tile"
      className="group flex flex-col overflow-hidden rounded-lg border border-line bg-surface transition hover:shadow-lg"
    >
      {category.mainImageUrl ? (
        <div className="relative aspect-[16/9] overflow-hidden bg-surface-alt">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={category.mainImageUrl}
            alt=""
            className="h-full w-full object-cover transition group-hover:scale-105"
            loading="lazy"
          />
        </div>
      ) : (
        <div className="flex aspect-[16/9] items-center justify-center bg-surface-alt text-subtle">
          <span className="text-3xl font-bold text-subtle">
            {category.name.charAt(0).toUpperCase()}
          </span>
        </div>
      )}
      <div className="p-4">
        <h3 className="text-base font-semibold leading-snug text-fg group-hover:text-accent-text">
          {category.name}
        </h3>
      </div>
    </LocalizedLink>
  );
}
