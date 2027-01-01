import type { EntityManager } from '@mikro-orm/postgresql';
import {
  ERROR_CODES,
  PRODUCT_REVIEW_EXPORT_SOURCE,
  type CatalogProductReadPort,
  type ProductReviewImportOptions,
  type ProductReviewImportPort,
  type ProductReviewImportReport,
  type ProductReviewImportRow,
} from '@endora-commerce/contracts';
import type { CommandBus } from '@endora-commerce/platform/commands';
import { HttpError } from '@endora-commerce/platform/http';
import type { SalesChannelResolutionPort } from '@endora-commerce/platform/kernel';
import { getTenantContext } from '@endora-commerce/platform/tenancy';
import { alreadyStored, importReviewsCommand, type ReviewImportItem } from '../commands/review-import.command.js';
import { ProductReview } from '../entities/product-review.entity.js';
import type { RatingSummaryService } from './rating-summary.service.js';
import { readImportRow, type RowRefusal } from './review-import-row.js';
import type { ProductReviewsRevalidation } from './storefront-revalidation.js';

/** The rows one `product_review.import` Command stores. */
export const IMPORT_BATCH = 500;
const EXPORT_PAGE = 500;
/** The most of a refused cell its sentence quotes. */
const QUOTED_LENGTH = 80;

export interface ReviewImportDeps {
  readonly emFactory: () => EntityManager;
  readonly commandBus: Pick<CommandBus, 'run'>;
  readonly products: () => Pick<CatalogProductReadPort, 'findBySkus' | 'findVariantsBySkus' | 'findByIds'>;
  readonly channels: () => Pick<SalesChannelResolutionPort, 'listAll'>;
  readonly summaries: Pick<RatingSummaryService, 'recomputeProducts'>;
  readonly revalidation: Pick<ProductReviewsRevalidation, 'products'>;
  /** One of this module's own messages. */
  readonly translate: (key: string, language: string, params: Record<string, string>) => Promise<string>;
}

/** `productReviewImportPort` (`specs/215-product-reviews/` contracts/ports-and-events.md §2). */
export class ReviewImportService implements ProductReviewImportPort {
  constructor(private readonly deps: ReviewImportDeps) {}

  async importBatch(rows: readonly ProductReviewImportRow[], options: ProductReviewImportOptions): Promise<ProductReviewImportReport> {
    const mode = getTenantContext()?.mode;
    if (mode !== 'all' && mode !== 'system') {
      throw new HttpError(
        403,
        ERROR_CODES.PRODUCT_REVIEW_IMPORT_UNSCOPED_ONLY,
        'An imported review belongs to no organization, so an administrator limited to some organizations cannot import reviews.',
      );
    }
    const now = new Date();
    const channels = new Map((await this.deps.channels().listAll()).map((channel) => [channel.code, channel]));
    const seen = new Set<string>();
    const refused: Array<RowRefusal & { readonly index: number }> = [];
    let imported = 0;
    let skippedDuplicates = 0;
    for (let start = 0; start < rows.length; start += IMPORT_BATCH) {
      const read = rows.slice(start, start + IMPORT_BATCH).map((row) => readImportRow(row, channels, now));
      const productOf = await this.#productsOf(read.flatMap((review) => ('code' in review ? [] : [review.sku])));
      const items: ReviewImportItem[] = [];
      for (const [offset, review] of read.entries()) {
        const productId = 'code' in review ? undefined : productOf.get(review.sku);
        if ('code' in review) {
          refused.push({ ...review, index: start + offset });
        } else if (productId === undefined) {
          refused.push({ code: 'unknown_sku', value: review.sku, index: start + offset });
        } else {
          const key = `${review.externalSource}\n${review.externalId}`;
          if (seen.has(key)) skippedDuplicates += 1;
          else items.push({ ...review, productId });
          seen.add(key);
        }
      }
      if (items.length === 0) continue;
      if (options.dryRun) {
        const stored = await alreadyStored(this.deps.emFactory(), items);
        imported += items.length - stored.size;
        skippedDuplicates += stored.size;
      } else {
        const result = await this.deps.commandBus.run(importReviewsCommand(items, this.deps.summaries));
        imported += result.imported;
        skippedDuplicates += result.duplicates;
        await this.deps.revalidation.products(result.productIds);
      }
    }
    return { imported, skippedDuplicates, errors: await this.#worded(refused, options.language) };
  }

  /** Every review the caller may read, oldest id first. */
  async *exportRows(): AsyncGenerator<ProductReviewImportRow> {
    const channelCodes = new Map((await this.deps.channels().listAll()).map((channel) => [channel.id, channel.code]));
    let after: string | null = null;
    for (;;) {
      const page: ProductReview[] = await this.deps
        .emFactory()
        .find(ProductReview, after === null ? {} : { id: { $gt: after } }, { orderBy: { id: 'asc' }, limit: EXPORT_PAGE, disableIdentityMap: true });
      const products = await this.deps.products().findByIds([...new Set(page.map((review) => review.productId))]);
      const skus = new Map(products.map((product) => [product.id, product.sku]));
      for (const review of page) {
        yield {
          sku: skus.get(review.productId) ?? '',
          rating: String(review.rating),
          title: review.title ?? '',
          body: review.body ?? '',
          author_name: review.displayName ?? '',
          created_at: review.createdAt.toISOString(),
          language: review.language,
          channel: channelCodes.get(review.salesChannelId) ?? '',
          status: review.status,
          verified_at_source: String(review.verified),
          source: review.externalSource ?? PRODUCT_REVIEW_EXPORT_SOURCE,
          external_id: review.externalId ?? review.id,
          reply: review.replyBody ?? '',
          reply_at: review.repliedAt?.toISOString() ?? '',
        };
      }
      if (page.length < EXPORT_PAGE) return;
      after = page[page.length - 1]!.id;
    }
  }

  /** The live product each SKU names: a product's own, or the product of a variant (FR-051). */
  async #productsOf(skus: readonly string[]): Promise<Map<string, string>> {
    const asked = [...new Set(skus)].filter((sku) => sku !== '');
    if (asked.length === 0) return new Map();
    const found = new Map((await this.deps.products().findBySkus(asked, { liveOnly: true })).map((product) => [product.sku, product.id]));
    const rest = asked.filter((sku) => !found.has(sku));
    const variants = rest.length === 0 ? [] : await this.deps.products().findVariantsBySkus(rest);
    if (variants.length === 0) return found;
    const parents = await this.deps.products().findByIds([...new Set(variants.map((variant) => variant.parentProductId))], { liveOnly: true });
    const live = new Set(parents.map((product) => product.id));
    for (const variant of variants) if (live.has(variant.parentProductId)) found.set(variant.sku, variant.parentProductId);
    return found;
  }

  /** The refusals in the caller's language, a repeated one worded once. */
  async #worded(refused: ReadonlyArray<RowRefusal & { readonly index: number }>, language: string): Promise<ProductReviewImportReport['errors']> {
    const sentences = new Map<string, Promise<string>>();
    return Promise.all(
      refused.map(async ({ index, code, value = '' }) => {
        const quoted = value.length > QUOTED_LENGTH ? `${value.slice(0, QUOTED_LENGTH)}…` : value;
        const key = `${code}\n${quoted}`;
        const sentence = sentences.get(key) ?? this.deps.translate(`import.refusals.${code}`, language, { value: quoted });
        sentences.set(key, sentence);
        return { index, code, reason: await sentence };
      }),
    );
  }
}
