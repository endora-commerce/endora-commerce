/**
 * The stylesheets this storefront imports for their side effect only —
 * `app/globals.css` and `@endora-commerce/cms-components/styles.css`.
 *
 * TypeScript 6 checks that every side-effect import resolves
 * (`noUncheckedSideEffectImports` is on by default), and a `.css` file has no
 * declarations to resolve to. Next.js declares `*.module.css` and not a plain
 * stylesheet; its build is what resolves and bundles these files. The pattern is
 * a wildcard because `./globals.css` is relative, and an ambient declaration
 * cannot name a relative specifier.
 */
declare module '*.css';
