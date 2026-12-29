---
"@endora-commerce/cli": minor
---

**Breaking.** For the author of a module package: `endora check` runs the new rule `check:entity-null-comparisons` and fails when a property declared in an `*.entity.ts` is compared with `=== null` or `!== null`. A column that is NULL in the database is `undefined` on a loaded entity, so such a comparison never sees it. Write `== null` or `!= null`, read the property as `?? null`, or test it for `undefined` in the same condition. The rule reads types, so the package's dependencies have to be installed; it takes a few seconds (#3257).
