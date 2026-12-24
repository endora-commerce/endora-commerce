import type { ReactNode } from 'react';
import { categoryLogicalPath, type CategoryNode } from '@endora-commerce/contracts';
import { LocalizedLink } from '../lib/i18n/localized-link';
import { tForLocale } from '../lib/i18n/messages';
import { TwoRowList } from './TwoRowList';

/**
 * Links to the categories directly under this one, in the operator's order, at each one's address in
 * the page's language. The navigation menu holds only the first department's children in its HTML, so
 * for the others this is the way in for a visitor without a mouse and for a search engine. Nothing is
 * rendered for a category without children.
 */
export function SubcategoryLinks({ categories, locale }: { categories: readonly CategoryNode[]; locale: string }): ReactNode {
  if (categories.length === 0) return null;
  const t = tForLocale(locale);
  return (
    <nav aria-label={t('commerce.listing.subcategories')} className="mt-4 mb-6">
      <TwoRowList
        count={categories.length}
        showAll={t('commerce.listing.subcategoriesShowAll').replace('{count}', String(categories.length))}
        showFewer={t('commerce.listing.subcategoriesShowFewer')}
      >
        {categories.map((category) => (
          <li key={category.id}>
            <LocalizedLink href={categoryLogicalPath(category.urlKey)} className="btn btn--outline btn--sm max-md:min-h-touch">
              {category.name}
            </LocalizedLink>
          </li>
        ))}
      </TwoRowList>
    </nav>
  );
}
