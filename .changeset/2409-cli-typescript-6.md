---
"@endora-commerce/cli": minor
---

`@endora-commerce/cli` depends on `typescript` `^6.0.3` (was `^5.9.3`), and that is the range
`endora new instance` writes as a new instance's root `typescript` devDependency, so a generated
instance now needs TypeScript 6.0.3 or a later 6.x. The rendered files follow TypeScript 6:

- `endora new instance` writes `admin/tsconfig.json` without `baseUrl`, which TypeScript 6
  deprecates (TS5101). Every `paths` target there starts with `./`, so resolution is unchanged.
  `tsconfig.json`, `backend/tsconfig.json` and `backend/tsconfig.apps.json` are unchanged.
- `endora upgrade` recognises the `admin/tsconfig.json` that 0.113.0, 0.114.0 and 0.115.0 rendered
  and moves an unedited one to the new rendering; an edited one is reported, as before. It does not
  change an instance's `typescript` range.
- `endora new module` writes `outDir` in `tsconfig.build.json` and `tsconfig.ui.json`, beside
  `rootDir`, and no longer in the no-emit `tsconfig.json`. With `outDir` there, TypeScript 6
  defaults `rootDir` to the package directory and reports every sibling source the `paths` block
  reaches as TS6059.
- `endora new storefront` copies the reference storefront's `stylesheets.d.ts` (`declare module
  '*.css';`, listed in its `tsconfig.json` `include`). TypeScript 6 checks side-effect imports, and
  Next.js declares `*.module.css` only, so without it `app/globals.css` and
  `@endora-commerce/cms-components/styles.css` are TS2882. Its `package.json` declares
  `typescript` `^6.0.3`.

An existing instance keeps its own `typescript` range until the operator moves it; the upgrade
notes for 0.116.0 list the steps.
