import { parseSeoCanonicalOverride, type SeoCanonicalInvalidDetails, type SeoCanonicalOverride } from '@endora-commerce/contracts';
import type { SeoPageRef } from './seo-file-columns.js';

/** Why a canonical cell is refused; `target_missing` is its owner's answer, not {@link readCanonicalCell}'s. */
export type CanonicalRefusal = SeoCanonicalInvalidDetails['reason'];

/**
 * Spec 220 (`contracts/directives-api.md` §1) — the one check of a canonical cell of `page`, whoever
 * writes it: the SEO screen, the product save, an import file. Pure: whether an identity target
 * exists is asked apart.
 */
export function readCanonicalCell(
  page: SeoPageRef,
  cell: string,
): { readonly ok: true; readonly value: SeoCanonicalOverride } | { readonly ok: false; readonly reason: CanonicalRefusal } {
  const parsed = parseSeoCanonicalOverride(cell);
  if (!parsed.ok) return { ok: false, reason: parsed.problem };
  const { value } = parsed;
  if (value.kind === 'entity' && value.entityType === page.entityType && value.entityId === page.entityId.toLowerCase()) {
    return { ok: false, reason: 'target_self' };
  }
  return parsed;
}
