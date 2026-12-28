import type { EmailCatalogLinkResolver } from '@endora-commerce/email-components/tree/catalog-links';

const TTL_MS = 60_000;
const MAX_ENTRIES = 100;

/**
 * The product and category links of a mailing are the same for every recipient, and a message is
 * rendered per recipient (issue #3269): one answer per channel, language and ids is kept for a
 * minute. Recipients rendered at the same time share one lookup. A lookup that failed is not kept,
 * so the retried job asks again.
 */
export function memoisedCatalogLinks(
  resolve: EmailCatalogLinkResolver,
  now: () => number = Date.now,
): EmailCatalogLinkResolver {
  const entries = new Map<string, { readonly expires: number; readonly links: ReturnType<EmailCatalogLinkResolver> }>();
  return (input) => {
    const key = JSON.stringify([input.salesChannelId, input.language, input.productIds, input.categoryIds]);
    const held = entries.get(key);
    if (held && held.expires > now()) return held.links;
    entries.delete(key);
    if (entries.size >= MAX_ENTRIES) entries.delete(entries.keys().next().value!);
    const entry = { expires: now() + TTL_MS, links: resolve(input) };
    entries.set(key, entry);
    entry.links.catch(() => {
      if (entries.get(key) === entry) entries.delete(key);
    });
    return entry.links;
  };
}
