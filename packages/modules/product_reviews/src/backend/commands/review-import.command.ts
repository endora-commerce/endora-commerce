import { randomUUID } from 'node:crypto';
import type { EntityManager } from '@mikro-orm/postgresql';
import { PRODUCT_REVIEW_EXPORT_SOURCE } from '@endora-commerce/contracts';
import type { Command } from '@endora-commerce/platform/commands';
import { ProductReview } from '../entities/product-review.entity.js';
import type { ImportedReview } from '../services/review-import-row.js';

export const PRODUCT_REVIEW_IMPORT_ACTION = 'product_review.import';

/** On an imported rejected review, which has no reason of this platform's. Stored, so English in every language. */
export const IMPORTED_REJECTION_NOTE = 'Rejected in the source system; imported.';

export interface ReviewImportItem extends ImportedReview {
  readonly productId: string;
}

export interface ReviewImportResult {
  readonly imported: number;
  readonly duplicates: number;
  /** The products a review was added to. */
  readonly productIds: readonly string[];
}

const externalKey = (source: string, id: string): string => `${source}\n${id}`;
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/**
 * Of `items`, the ones already here: imported before under the same `source` and `external_id`, or
 * exported from this very instance, where `endora` names the review's own id (FR-053).
 */
export async function alreadyStored(em: EntityManager, items: readonly ReviewImportItem[]): Promise<Set<ReviewImportItem>> {
  const bySource = new Map<string, string[]>();
  for (const item of items) bySource.set(item.externalSource, [...(bySource.get(item.externalSource) ?? []), item.externalId]);
  const known = new Set<string>();
  for (const [externalSource, ids] of bySource) {
    const found = await em.find(ProductReview, { externalSource, externalId: { $in: ids } }, { fields: ['externalId'], disableIdentityMap: true });
    for (const review of found) known.add(externalKey(externalSource, review.externalId!));
  }
  const ownIds = (bySource.get(PRODUCT_REVIEW_EXPORT_SOURCE) ?? []).filter((id) => UUID.test(id)).map((id) => id.toLowerCase());
  const own = new Set(
    ownIds.length === 0 ? [] : (await em.find(ProductReview, { id: { $in: ownIds } }, { fields: ['id'], disableIdentityMap: true })).map((review) => review.id),
  );
  return new Set(
    items.filter(
      (item) =>
        known.has(externalKey(item.externalSource, item.externalId)) ||
        (item.externalSource === PRODUCT_REVIEW_EXPORT_SOURCE && own.has(item.externalId.toLowerCase())),
    ),
  );
}

/**
 * `product_review.import` — one batch of historical reviews (`specs/215-product-reviews/`
 * contracts/import-csv.md; FR-051 – FR-054), and the rating summaries of the products it touched.
 *
 * The reviews are authorless and keep their source's dates. `verifiedAtSource` is the importing
 * operator's word: it is never compared with this shop's orders. Imports wait for each other at one
 * lock, so what is already here is read once and stays true until the batch is stored.
 *
 * The entry counts, and holds nothing a review says. `duplicates` are those of this batch's rows; the
 * caller drops the ones the file itself repeats.
 */
export function importReviewsCommand(
  items: readonly ReviewImportItem[],
  summaries: { recomputeProducts(em: EntityManager, productIds: Iterable<string>): Promise<void> },
): Command<ReviewImportResult> {
  return {
    action: PRODUCT_REVIEW_IMPORT_ACTION,
    objectType: 'product_review',
    objectId: randomUUID(),
    run: async (ctx) => {
      const em = ctx.em as EntityManager;
      await em.execute(`select pg_advisory_xact_lock(hashtext('product_reviews:import'))`);
      const stored = await alreadyStored(em, items);
      const added = items.filter((item) => !stored.has(item));
      const productIds = [...new Set(added.map((item) => item.productId))].sort();
      const result: ReviewImportResult = { imported: added.length, duplicates: stored.size, productIds };
      if (added.length === 0) return { result, skipAudit: true };
      for (const item of added) {
        em.persist(
          em.create(ProductReview, {
            productId: item.productId,
            salesChannelId: item.salesChannelId,
            language: item.language,
            rating: item.rating,
            title: item.title,
            body: item.body,
            displayName: item.displayName,
            status: item.status,
            rejectionReason: item.status === 'rejected' ? 'other' : null,
            internalNote: item.status === 'rejected' ? IMPORTED_REJECTION_NOTE : null,
            verified: item.verifiedAtSource,
            verificationBasis: item.verifiedAtSource ? 'source' : null,
            source: 'import',
            externalSource: item.externalSource,
            externalId: item.externalId,
            replyBody: item.reply?.body ?? null,
            repliedAt: item.reply?.at ?? null,
            createdAt: item.createdAt,
            authoredAt: item.createdAt,
          }),
        );
      }
      await summaries.recomputeProducts(em, productIds);
      const verifiedAtSource = added.filter((item) => item.verifiedAtSource).length;
      return {
        result,
        before: null,
        after: { imported: added.length, duplicates: stored.size, verifiedAtSource, notVerified: added.length - verifiedAtSource },
      };
    },
  };
}
