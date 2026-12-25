'use client';

import type { ReactNode } from 'react';
import { JsonLd } from '../../lib/seo/JsonLd';
import { useLocalizedPath } from '../../lib/i18n/localized-link';

/**
 * The `BreadcrumbList` of a trail. A client component for one reason: each `item` goes through the
 * function the visible crumb link goes through (`useLocalizedPath`), so a crawler reads the address
 * the visitor sees, the page's language prefix included (issue #2879). It is still rendered on the
 * server like the rest of the page.
 *
 * `origin` comes from the server, the only side that knows the page's origin (`pageOrigin()`: the
 * channel's storefront origin, else `siteUrl()`).
 */
export function BreadcrumbListJsonLd({
  crumbs,
  origin,
}: {
  crumbs: readonly { href: string | null; label: string }[];
  origin: string;
}): ReactNode {
  const localize = useLocalizedPath();
  return (
    <JsonLd
      data={{
        '@context': 'https://schema.org',
        '@type': 'BreadcrumbList',
        itemListElement: crumbs.map((crumb, index) => ({
          '@type': 'ListItem',
          position: index + 1,
          name: crumb.label,
          ...(crumb.href !== null ? { item: new URL(localize(crumb.href), origin).toString() } : {}),
        })),
      }}
    />
  );
}
