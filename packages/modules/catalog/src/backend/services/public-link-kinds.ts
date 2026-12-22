import { ERROR_CODES, type ProductLinkKind } from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';
import type { StoredProductLinkKind } from '../entities/product-link.entity.js';

/**
 * `specs/208-quote-line-editing/` R-5, FR-035 (S3) — the link kinds a non-admin reader may see.
 *
 * A **positive allow-list**, deliberately never written as "every kind but `accessory`": a stored kind
 * added later is then private by default, and no storefront, API-key or port read can start answering it
 * because someone forgot a guard. Every reader outside the admin HTTP surface filters through
 * {@link publicLinkKindWhere}.
 */
export const PUBLIC_LINK_KINDS: readonly ProductLinkKind[] = Object.freeze(['related', 'up_sell', 'cross_sell']);

const PUBLIC = new Set<string>(PUBLIC_LINK_KINDS);

/** Whether a stored kind is one a non-admin reader may see. */
export function isPublicLinkKind(kind: StoredProductLinkKind): kind is ProductLinkKind {
  return PUBLIC.has(kind);
}

/**
 * The `kind` condition of a non-admin link read: the one public kind asked for, or every public kind.
 * A kind outside the allow-list (only reachable past the type system) matches nothing.
 */
export function publicLinkKindWhere(kind?: ProductLinkKind): { kind: { $in: ProductLinkKind[] } } {
  if (kind === undefined) return { kind: { $in: [...PUBLIC_LINK_KINDS] } };
  return { kind: { $in: PUBLIC.has(kind) ? [kind] : [] } };
}

/**
 * Refuse a write through a non-admin surface (the published `productLinkService` port) that names a kind
 * outside the allow-list, before anything is written: `400 VALIDATION_FAILED` at `links[<i>].kind`, so
 * the whole batch is refused. Only a caller that casts past `ProductLinkKind` reaches it.
 */
export function assertPublicLinkKinds(inputs: ReadonlyArray<{ readonly kind: string }>): void {
  const index = inputs.findIndex((input) => !PUBLIC.has(input.kind));
  if (index === -1) return;
  throw new HttpError(
    400,
    ERROR_CODES.VALIDATION_FAILED,
    `Link kind "${inputs[index]!.kind}" cannot be written here: only ${PUBLIC_LINK_KINDS.join(', ')} can.`,
    [{ path: `links[${index}].kind`, issue: 'not_a_public_link_kind' }],
  );
}
