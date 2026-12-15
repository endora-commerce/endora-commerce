---
"@endora-commerce/cli": patch
---

The `hand-written-audit` finding of `check:command-coverage` (and `endora check` over a module package) now ends its hint by pointing at the header of `packages/cli/src/rules/command-coverage.ts`, which lists the rows that may take a `command-coverage-ignore`, instead of naming only a row about a different object.
