import {
  apiAttributeTypeOf,
  QUOTE_LINE_CATALOG_NEUTRAL_ENTRY,
  quoteLineCatalogKey,
  type AdminLineCheckOperator,
  type CatalogAttributeReadPort,
  type CatalogAttributeView,
  type CatalogGalleryPort,
  type CatalogProductReadPort,
  type CatalogProductRecord,
  type CatalogProductVariantRecord,
  type QuoteLineCatalog,
  type QuoteLineCatalogEntry,
} from '@endora-commerce/contracts';
import { localized } from '../../document/texts.js';
import { quoteBooleanTextsIn, type QuoteDocumentTranslate } from '../document/texts-in.js';
import type { QuoteLineVisibility } from './admin-product-visibility.js';
import { displayAttributeValue, mergedAttributeValues } from './line-attribute-values.js';
import type { LineSettingsReaders } from './line-settings.js';

/**
 * `specs/208-quote-line-editing/` T040 (research R-7; `contracts/quote-line-api.md` §3; FR-005,
 * FR-007, FR-009, FR-010, FR-026, FR-027) — the admin-only identification data of quote lines:
 * product code, thumbnail, the configured attribute cells and the kind value, read at display
 * time (no snapshot).
 *
 * **Visibility first (Q-13, S2).** The product, variant and gallery ports have no visibility
 * policy, so the operator's visible lines are decided before any of them is asked, and only the ids
 * those lines name are read. Every line the operator may not see — a hidden product, a hidden
 * variant of a visible product, everything for a `no_category` role — answers the one neutral entry
 * that an unknown, deleted or archived product answers, so the reply cannot tell them apart.
 * `columns` and `kind` come from attribute definitions, name no product, and are never narrowed.
 *
 * **Cost.** One call per port per request, whatever the number of lines: `visibleLines`, the
 * settings readers, `listAll`, `findByIds`, `listVariantsByProductIds`, `primaryImageUrls`, and the
 * bundle's yes and no.
 */

export interface LineCatalogDeps {
  readonly visibility: Pick<QuoteLineVisibility, 'visibleLines'>;
  readonly catalogProducts: Pick<CatalogProductReadPort, 'findByIds' | 'listVariantsByProductIds'>;
  readonly attributes: Pick<CatalogAttributeReadPort, 'listAll'>;
  readonly gallery: Pick<CatalogGalleryPort, 'primaryImageUrls'>;
  readonly settings: LineSettingsReaders;
  /**
   * The module bundle, for the yes and no a boolean cell prints (#2582): the same texts the quote PDF
   * prints, so a cell and its PDF row agree. Absent, the built-in pair of the language is used.
   */
  readonly translate?: QuoteDocumentTranslate;
}

export interface LineCatalogRequest {
  readonly lines: ReadonlyArray<{ readonly productId: string; readonly variantId: string | null }>;
  /** The channel the thumbnail is resolved in; `null` = the global gallery. */
  readonly channelId: string | null;
  /** The admin's language, for labels and formatted values. */
  readonly language: string;
}

export interface LineCatalog {
  /**
   * `operator` is the requesting administrator (`RfqAdminService.operatorOf`), never the system
   * scope: a read with no administrator is not a thing this service serves. A failure of the
   * visibility read rejects the whole read.
   */
  read(operator: AdminLineCheckOperator, request: LineCatalogRequest): Promise<QuoteLineCatalog>;
}

const isSingleSelect = (attribute: CatalogAttributeView): boolean =>
  apiAttributeTypeOf(attribute.valueType, attribute.displayAsSlider) === 'select';

const labelOf = (attribute: CatalogAttributeView, language: string): string =>
  localized(attribute.label, language, attribute.labelDefault || attribute.key);

/** The stored kind value, when it is one of the attribute's current options. */
function kindValueOf(raw: unknown, attribute: CatalogAttributeView): string | null {
  const value = Array.isArray(raw) ? (raw.length === 1 ? raw[0] : undefined) : raw;
  if (typeof value !== 'string') return null;
  return (attribute.options ?? []).some((option) => option.value === value) ? value : null;
}

export function createLineCatalog(deps: LineCatalogDeps): LineCatalog {
  return {
    async read(operator, request) {
      const { language } = request;

      // One line per key: the same product and variant answer the same entry.
      const lines = new Map<string, { productId: string; variantId: string | null }>();
      for (const line of request.lines) {
        const productId = line.productId.toLowerCase();
        const variantId = line.variantId ? line.variantId.toLowerCase() : null;
        lines.set(quoteLineCatalogKey(productId, variantId), { productId, variantId });
      }
      const keyed = [...lines];

      // Visibility before any product, variant or gallery read (R-7 *Visibility*). Not caught.
      const visible = keyed.length > 0 ? await deps.visibility.visibleLines(operator, keyed.map(([, line]) => line)) : [];
      const shown = keyed.filter((_, index) => visible[index] === true);

      const productIds = [...new Set(shown.map(([, line]) => line.productId))];
      const variantParents = [...new Set(shown.filter(([, line]) => line.variantId).map(([, line]) => line.productId))];

      const [columnKeys, kindKey, attributes, products, variants, booleans] = await Promise.all([
        deps.settings.lineAttributeColumns(),
        deps.settings.kindAttribute(),
        deps.attributes.listAll(),
        productIds.length > 0 ? deps.catalogProducts.findByIds(productIds) : ([] as CatalogProductRecord[]),
        variantParents.length > 0
          ? deps.catalogProducts.listVariantsByProductIds(variantParents)
          : ([] as CatalogProductVariantRecord[]),
        quoteBooleanTextsIn(deps.translate, language, { channel: request.channelId }),
      ]);

      // An exact lookup: a key is never a prototype hit.
      const attributeByKey = new Map(attributes.map((attribute) => [attribute.key, attribute]));
      const columns = columnKeys.flatMap((key) => {
        const attribute = attributeByKey.get(key);
        return attribute ? [attribute] : [];
      });
      const kindAttribute = kindKey !== '' ? attributeByKey.get(kindKey) : undefined;
      const kind = kindAttribute && isSingleSelect(kindAttribute) ? kindAttribute : null;

      const productById = new Map(
        products.filter((product) => !product.deletedAt && !product.archivedAt).map((product) => [product.id, product]),
      );
      const variantById = new Map(variants.map((variant) => [variant.id, variant]));

      // Lines that resolve: a live product, and the line's own variant of it when it names one.
      interface ResolvedLine {
        readonly key: string;
        readonly product: CatalogProductRecord;
        readonly variant: CatalogProductVariantRecord | null;
      }
      const resolved = shown.flatMap(([key, line]): ResolvedLine[] => {
        const product = productById.get(line.productId);
        if (!product) return [];
        if (line.variantId === null) return [{ key, product, variant: null }];
        const variant = variantById.get(line.variantId);
        return variant && variant.parentProductId === product.id ? [{ key, product, variant }] : [];
      });

      const thumbnailIds = [...new Set(resolved.map(({ product }) => product.id))];
      const thumbnails =
        thumbnailIds.length > 0
          ? await deps.gallery.primaryImageUrls(thumbnailIds, request.channelId)
          : new Map<string, string | null>();

      const entries: Record<string, QuoteLineCatalogEntry> = {};
      for (const [key] of keyed) entries[key] = QUOTE_LINE_CATALOG_NEUTRAL_ENTRY;
      for (const { key, product, variant } of resolved) {
        const merged = mergedAttributeValues(product, variant);
        const values: Record<string, string | null> = {};
        for (const column of columns) {
          const text = displayAttributeValue(merged[column.key], column.options ?? [], language, booleans);
          values[column.key] = text === '' ? null : text;
        }
        entries[key] = {
          exists: true,
          sku: variant?.sku ?? product.sku,
          thumbnailUrl: thumbnails.get(product.id) ?? null,
          values,
          kindValue: kind ? kindValueOf(merged[kind.key], kind) : null,
        };
      }

      return {
        columns: columns.map((column) => ({ key: column.key, label: labelOf(column, language) })),
        kind: kind
          ? {
              key: kind.key,
              label: labelOf(kind, language),
              options: (kind.options ?? []).map((option) => ({
                value: option.value,
                label: localized(option.label, language, option.labelDefault || option.value),
              })),
            }
          : null,
        entries,
      };
    },
  };
}
