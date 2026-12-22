import type {
  AdminLineCheckOperator,
  CatalogProductReadPort,
  CatalogProductRecord,
  QuoteAccessorySuggestions,
} from '@endora-commerce/contracts';
import type { QuoteLineVisibility } from './admin-product-visibility.js';

/**
 * `specs/208-quote-line-editing/` T044/T045 (research R-10; `contracts/quote-line-api.md` §4;
 * FR-017–019; Q-13, S2) — the accessories to suggest for a batch of products just put on a quote.
 *
 * **Visibility on both ends.** The catalogue read port has no visibility policy, so:
 *  - the requested **source** ids the administrator may not see are dropped before any link is read —
 *    a hidden product suggests nothing and never appears in `suggestedBy`;
 *  - the accessory **targets** are vetted the same way after the inactive, archived and deleted ones are
 *    left out.
 * Both use `visibleLines` — the live check the quote write side's refusal is built on — with no variant,
 * so a suggestion is exactly a product the administrator could put on the quote. A failure of that read
 * while `product_visibility_rules` is on rejects the request; with it off nothing is narrowed.
 *
 * **One level, constant cost.** Only the requested products' own links are read: an accessory's
 * accessories are never listed. Four port calls at most, whatever the batch: two visibility reads, one
 * link read, one product read. Nothing is written or audited.
 */

export interface AccessorySuggestionsDeps {
  readonly visibility: Pick<QuoteLineVisibility, 'visibleLines'>;
  readonly catalogProducts: Pick<CatalogProductReadPort, 'listAccessoryLinksBySourceIds' | 'findByIds'>;
}

export interface AccessorySuggestions {
  /** `operator` is the requesting administrator (`RfqAdminService.operatorOf`); never the system scope. */
  suggest(operator: AdminLineCheckOperator, productIds: readonly string[]): Promise<QuoteAccessorySuggestions>;
}

const isOffered = (product: CatalogProductRecord): boolean =>
  product.status === 'active' && !product.archivedAt && !product.deletedAt;

async function visibleIds(
  visibility: AccessorySuggestionsDeps['visibility'],
  operator: AdminLineCheckOperator,
  ids: readonly string[],
): Promise<string[]> {
  if (ids.length === 0) return [];
  const answers = await visibility.visibleLines(
    operator,
    ids.map((productId) => ({ productId, variantId: null })),
  );
  return ids.filter((_, index) => answers[index] === true);
}

export function createAccessorySuggestions(deps: AccessorySuggestionsDeps): AccessorySuggestions {
  return {
    async suggest(operator, productIds) {
      const requested = [...new Set(productIds.map((productId) => productId.toLowerCase()))];

      // Hidden sources are dropped before links are read (S2). Not caught.
      const sources = await visibleIds(deps.visibility, operator, requested);
      if (sources.length === 0) return { suggestions: [] };

      const links = await deps.catalogProducts.listAccessoryLinksBySourceIds(sources);
      if (links.length === 0) return { suggestions: [] };

      const targetIds = [...new Set(links.map((l) => l.targetProductId))];
      const offered = (await deps.catalogProducts.findByIds(targetIds)).filter(isOffered);
      const shown = new Set(await visibleIds(deps.visibility, operator, offered.map((p) => p.id)));
      const productById = new Map(offered.filter((p) => shown.has(p.id)).map((p) => [p.id, p]));

      // By the first suggesting product's index in the request, then link position (the port's order).
      const bySource = new Map<string, string[]>();
      for (const l of links) {
        const targets = bySource.get(l.sourceProductId) ?? [];
        targets.push(l.targetProductId);
        bySource.set(l.sourceProductId, targets);
      }
      const suggestions = new Map<string, { product: CatalogProductRecord; suggestedBy: string[] }>();
      for (const source of sources) {
        for (const targetId of bySource.get(source) ?? []) {
          const product = productById.get(targetId);
          if (!product) continue;
          const entry = suggestions.get(targetId);
          if (!entry) suggestions.set(targetId, { product, suggestedBy: [source] });
          else if (!entry.suggestedBy.includes(source)) entry.suggestedBy.push(source);
        }
      }

      return {
        suggestions: [...suggestions.values()].map(({ product, suggestedBy }) => ({
          product: { id: product.id, sku: product.sku, name: product.name, slug: product.slug },
          suggestedBy,
        })),
      };
    },
  };
}
