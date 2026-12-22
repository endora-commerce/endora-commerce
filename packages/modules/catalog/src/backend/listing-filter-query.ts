import { ERROR_CODES, isAttributeKey } from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';

/**
 * What narrows a storefront listing beside its text query: the category and
 * the attribute filters.
 */
export interface ListingFilterQuery {
  /** `filter[category]=<slug>` — the category and its active subtree. */
  categorySlug?: string;
  /** `filter[attr.<key>]=<value>`, repeated — OR within a key, AND across keys. */
  attributeFilters?: Record<string, string[]>;
}

/**
 * Issue #1380 — the narrowing part of a listing's query string, read once for
 * `GET /catalog/products` and `GET /catalog/filters`, so the facet counts are
 * asked exactly the question the list they sit beside is asked. Hand-parsed
 * because Fastify's default query parser flattens bracketed keys into strings.
 *
 * Every other parameter is not this function's and is ignored.
 */
export function parseListingFilterQuery(raw: Record<string, unknown>): ListingFilterQuery {
  const attributeFilters: Record<string, string[]> = {};
  let categorySlug: string | undefined;
  for (const [key, value] of Object.entries(raw)) {
    const attrMatch = /^filter\[attr\.([^\]]+)\]$/.exec(key);
    if (attrMatch && attrMatch[1]) {
      const attrKey = attrMatch[1];
      // Issue #687 — the key reaches the Meilisearch filter expression
      // unquoted, so a key no attribute could have stops here. It is one more
      // key that is not filterable: the same refusal both backends give an
      // undeclared one.
      if (!isAttributeKey(attrKey)) {
        throw new HttpError(
          400,
          ERROR_CODES.FILTER_NOT_ALLOWED,
          `Attribute "${attrKey}" is not filterable.`,
          [{ path: `filter[attr.${attrKey}]`, issue: 'attribute is not filterable' }],
        );
      }
      const values = Array.isArray(value) ? value.map(String) : [String(value)];
      attributeFilters[attrKey] = values;
      continue;
    }
    if (key === 'filter[category]' && typeof value === 'string') {
      categorySlug = value;
    }
  }
  return {
    ...(categorySlug !== undefined ? { categorySlug } : {}),
    ...(Object.keys(attributeFilters).length > 0 ? { attributeFilters } : {}),
  };
}
