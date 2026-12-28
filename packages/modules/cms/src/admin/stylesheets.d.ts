/**
 * The stylesheets this admin layer imports for their side effect only.
 *
 * TypeScript 6 checks that every side-effect import resolves
 * (`noUncheckedSideEffectImports` is on by default), and a `.css` subpath has no
 * declarations to resolve to. This program sets `types: []`, so the `*.css`
 * declaration `vite/client` carries is not here either. The admin application's
 * Vite build is what resolves and bundles these files; this only tells the
 * compiler the specifiers are real, one by one, so a misspelt stylesheet import
 * still fails the type-check.
 *
 * `tsc` emits no declaration for a `.d.ts` input, so nothing in `dist` carries it.
 */
declare module '@endora-commerce/cms-components/styles.css';
declare module '@puckeditor/core/no-external.css';
