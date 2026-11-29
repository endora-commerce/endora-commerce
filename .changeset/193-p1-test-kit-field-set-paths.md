---
'@endora-commerce/test-kit': minor
---

**`expectFieldSetMatchesSchemas` reads a host whose keys are not its wire names** (`specs/193-admin-form-extensions/` WP-P1). A third argument, `{ paths: { create?, update? } }` (`FieldSetSchemaPaths`, `FieldSetMatchOptions`), names the dotted member a schema carries a key under (`categories` → `categoryIds`, `attributeValues.*` → `attributes.*`); a path for a key the field set does not declare is reported.

The schemas are read through more wrappers: a pipe whose input does not type the value (`z.preprocess`, a `z.unknown()` pre-check) is read at its output; a union holds the declared type when one of its members does, and that member's bounds and options are compared (a scoped write, `null | { inherit: true } | value`); and a member the schema leaves untyped (`z.unknown()`) is held to nothing.

**Required on create now means "the create must carry a value"**: a key that is nullable, an array with no minimum, and a family member are not required. A declaration that said `required: true` over a nullable create member, or an array without `.min(1)`, is now reported; one that said `required: false` over them, which was reported before, now passes.
