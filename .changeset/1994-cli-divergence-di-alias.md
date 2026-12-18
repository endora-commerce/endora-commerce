---
"@endora-commerce/cli": patch
---

The divergence report `endora generate` writes (`deriveSeamSites` and `deriveDivergence` in `@endora-commerce/cli/lib/divergence.js`) reads a `di` taken off the module context — `const { di } = ctx`, `const { di: kernel } = ctx`, `const d = ctx.di`, and a `const` copy of one of those — as `ctx.di`, so a `decorate`, `register` or `providePort` call written on one is a site and an entry. A decoration of `commandBus`, `auditLogService`, `eventBus` or `emFactory` written that way is now the `deprecated-decoration` error, as the `ctx.di.decorate(...)` form already was. That finding is raised once per overlay module and registration, however many calls decorate it, where it was raised once per call.
