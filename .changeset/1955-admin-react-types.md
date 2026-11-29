---
'@endora-commerce/cli': patch
---

`endora new instance` declares `@types/react` and `@types/react-dom` in the admin member's
`devDependencies`, at the ranges the admin shell is built against (issue #1955). Without them the
admin `typecheck` failed on the template's own `admin/src/main.tsx` with TS7016. An existing instance
adds the two by hand: `pnpm --filter ./admin add -D @types/react@^19.2.14 @types/react-dom@^19.2.3`.
