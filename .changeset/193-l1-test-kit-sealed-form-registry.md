---
'@endora-commerce/test-kit': minor
---

`sealedFormRegistry(input)` on `@endora-commerce/test-kit/forms` (`specs/193-admin-form-extensions/` WP-L1): a form registry sealed over the given field sets, admin forms, overrides, origins and optional writers, as `composeModules` seals the root's. A module's own test asks it what the module asks of `formRegistry` — `validateLayout`, `layoutForms`, `layoutForm`, `layoutRekeys`, `bumpLayoutGeneration` — and for `effectiveForms()`, without naming the host's `./composition`. It throws what composition would throw. New types: `SealedFormRegistryInput`, `SealedFormRegistry`.
