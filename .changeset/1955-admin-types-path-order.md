---
'@endora-commerce/cli': patch
---

The admin member's `tsconfig.json` that `endora new instance` writes looks in `@types` before a
package's own files for a bare import (issue #1955). `react` and `react-dom` ship no types, so with
`./node_modules/*` first their untyped `.js` matched and the React types declared beside them were
never read: the admin `typecheck` failed with TS7016 on `react/jsx-runtime` and `react-dom/client`.
`endora upgrade` rewrites the file while it is still as 0.112.0 rendered it; in an edited one, change
`compilerOptions.paths['*']` to `["./node_modules/@types/*", "./node_modules/*"]`.
