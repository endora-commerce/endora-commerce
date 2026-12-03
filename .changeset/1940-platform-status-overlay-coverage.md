---
"@endora-commerce/platform": patch
---

`@endora-commerce/platform/lifecycle` exports `migrationCatalogueFor(configured, entries)` (issue
#1940). It takes the migration order a host built its ORM configuration from (`{ registered,
ownership }`, for example the result of `discoverConfiguredMigrations`) and the instance-resolved
manifest entries, and returns the catalogue `module:status` lists from: the same order, with every
overlay module in `entries` covered. An overlay module that ships no migration owns `[]` instead of
`null`.

The instance entry point (`runInstanceOperatorCommand`) already built its catalogue this way and now
calls this function. A host that supplies `OperatorRuntime.migrations` itself should return
`migrationCatalogueFor(await yourConfiguredMigrations(), entries)`. Otherwise `module:status <id>`
prints "not known to this platform's migration order" for a migration-less overlay module instead of
"(no migrations)".
