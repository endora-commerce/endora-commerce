import {
  ERROR_CODES,
  findLineVariantProblems,
  lineVariantRefusal,
  type CatalogProductReadPort,
  type LineVariantCode,
  type RfqStatus,
} from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';
import type { QuoteRequestItem } from '../entities/quote-request-item.entity.js';
import type { QuoteRequestItemGroup } from '../entities/quote-request-item-group.entity.js';

/**
 * Issue #3558 — a quote line of a product sold in variants names one of them. A buyer's line is
 * refused without one. An operator's may wait until the quote is shared, as its price may; a quote
 * the customer already holds can be completed line by line (`quote_request.complete_line_variant`).
 */
export type QuoteLineVariantReads = Pick<CatalogProductReadPort, 'findByIds' | 'listVariantsByProductIds'>;

type StoredLine = Pick<QuoteRequestItem, 'id' | 'productId' | 'productName' | 'position'> & {
  variantId?: string | null;
  variantLabel?: string | null;
  groupId?: string | null;
};

/** The statuses in which a missing variant can still be set, and still matters. */
export const COMPLETABLE_STATUSES: ReadonlySet<RfqStatus> = new Set<RfqStatus>([
  'Pending',
  'Created from admin',
  'Approved',
]);

/** The stored lines whose variant is missing or gone, by line id. A line of an unknown or deleted product is not judged. */
export async function quoteLineVariantCodes(
  reads: QuoteLineVariantReads,
  lines: ReadonlyArray<Pick<StoredLine, 'id' | 'productId' | 'variantId'>>,
): Promise<Map<string, LineVariantCode>> {
  if (lines.length === 0) return new Map();
  const products = new Map(
    (await reads.findByIds([...new Set(lines.map((line) => line.productId))], { liveOnly: true })).map((product) => [product.id, product]),
  );
  const judged = lines.flatMap((line) => {
    const product = products.get(line.productId);
    return product ? [{ id: line.id, product, variantId: line.variantId }] : [];
  });
  const problems = await findLineVariantProblems(reads, judged);
  return new Map(problems.map((problem) => [judged[problem.index]!.id, problem.code]));
}

/**
 * The operator's refusal, `409 QUOTE_LINE_VARIANT_MISSING`, naming each line in display order; `null`
 * when every line names a variant its product has.
 */
export async function missingVariantRefusal(
  reads: QuoteLineVariantReads,
  arranged: {
    readonly lines: readonly StoredLine[];
    readonly groups?: ReadonlyArray<Pick<QuoteRequestItemGroup, 'id' | 'name'>>;
  },
): Promise<HttpError | null> {
  const codes = await quoteLineVariantCodes(reads, arranged.lines);
  if (codes.size === 0) return null;
  const groupName = new Map((arranged.groups ?? []).map((group) => [group.id, group.name]));
  return new HttpError(
    409,
    ERROR_CODES.QUOTE_LINE_VARIANT_MISSING,
    'Quote Request has a line without a variant that can be ordered. Set the variant of each line.',
    {
      lines: arranged.lines
        .filter((line) => codes.has(line.id))
        .map((line) => ({
          id: line.id,
          position: line.position,
          productName: line.productName,
          variantLabel: line.variantLabel ?? null,
          groupName: line.groupId ? (groupName.get(line.groupId) ?? null) : null,
        })),
    },
  );
}

/** The buyer's side of the same condition: they cannot complete the line, the seller can. */
export function awaitingSellerError(): HttpError {
  return new HttpError(
    409,
    ERROR_CODES.QUOTE_AWAITING_SELLER,
    'The seller has to complete the quote before it can be ordered.',
  );
}

/** `422` for the first line whose variant is missing or wrong, naming all of them. */
export async function assertLineVariants(
  reads: Pick<CatalogProductReadPort, 'listVariantsByProductIds'>,
  lines: Parameters<typeof findLineVariantProblems>[1],
  options: { allowMissing?: boolean } = {},
): Promise<void> {
  const problems = await findLineVariantProblems(reads, lines);
  const refusal = lineVariantRefusal(
    options.allowMissing ? problems.filter((problem) => problem.code !== 'PRODUCT_VARIANT_REQUIRED') : problems,
  );
  if (refusal) throw new HttpError(refusal.status, refusal.code, refusal.message, refusal.details);
}
