/**
 * Filter landing pages — `specs/218-filter-landing-pages/` (issue #2668).
 *
 * The pure signature helpers live in `filter-landing-page-signature.ts`, a file that imports
 * nothing, so the storefront can name them by the Zod-free subpath
 * `@endora-commerce/contracts/filter-landing-page-signature`; they are re-exported here so every
 * other consumer names one file.
 */

export * from './filter-landing-page-signature.js';
