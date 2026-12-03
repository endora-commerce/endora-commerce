// Block custom CSS guard — feature 195 (`specs/195-page-builder-styling-gaps/`
// FR-005, research R-05). Every block's `customCss` in the language trees a
// page, template or block write carries is parsed before the write; the first
// refusal answers `422 PAGE_BUILDER_BLOCK_CSS_INVALID`, so nothing is stored and
// nothing is audited. The parse is `page-builder-core`'s, shared with the blog
// and catalog write paths; the `HttpError` is this module's, because the
// library cannot depend on the platform.

import { ERROR_CODES } from '@endora-commerce/contracts';
import { findBlockCssRefusalInTrees } from '@endora-commerce/page-builder-core/block-css';
import { HttpError } from '@endora-commerce/platform/http';

/** Refuse the first block whose custom CSS may not be stored. `details` fills the sentence's placeholders. */
export function assertBlockCss(languages: Record<string, unknown>): void {
  const refusal = findBlockCssRefusalInTrees(languages);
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
