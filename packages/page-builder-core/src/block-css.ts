/**
 * `@endora-commerce/page-builder-core/block-css` — the save half of the
 * per-block custom CSS (feature 195, research R-04). Backend only: it imports
 * postcss, which no browser bundle should carry. The render half is in the main
 * barrel.
 */

export {
  findBlockCssRefusalInTrees,
  validateBlockCss,
  type BlockCssRefusal,
  type BlockCssRefusalReason,
} from './block-css/validate.js';
export { BLOCK_CSS_MAX_LENGTH, blockCssHash, scopeBlockCss } from './block-css/scope.js';
