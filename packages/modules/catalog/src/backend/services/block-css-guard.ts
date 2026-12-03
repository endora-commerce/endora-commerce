// Block custom CSS guard — feature 195 (`specs/195-page-builder-styling-gaps/`
// FR-005, research R-05). A product's content attribute and a category's
// content are page-builder envelopes; every block's `customCss` in them is
// parsed before the write, and the first refusal answers
// `422 PAGE_BUILDER_BLOCK_CSS_INVALID`. The parse is `page-builder-core`'s,
// shared with cms and blog.

import { ERROR_CODES } from '@endora-commerce/contracts';
import { findBlockCssRefusalInTrees } from '@endora-commerce/page-builder-core/block-css';
import { HttpError } from '@endora-commerce/platform/http';

function languagesOf(envelope: unknown): Record<string, unknown> {
  if (typeof envelope !== 'object' || envelope === null) return {};
  const languages = (envelope as { languages?: unknown }).languages;
  return typeof languages === 'object' && languages !== null ? (languages as Record<string, unknown>) : {};
}

/** Refuse the first block of `envelope` whose custom CSS may not be stored. */
export function assertContentBlockCss(envelope: unknown): void {
  const refusal = findBlockCssRefusalInTrees(languagesOf(envelope));
  if (!refusal) return;
  throw new HttpError(
    422,
    ERROR_CODES.PAGE_BUILDER_BLOCK_CSS_INVALID,
    `The custom CSS of a ${refusal.blockType} block cannot be saved (${refusal.reason}: ${refusal.construct}).`,
    {
      blockType: refusal.blockType,
      reason: refusal.reason,
      construct: refusal.construct,
      line: refusal.line ?? 1,
      column: refusal.column ?? 1,
    },
  );
}
