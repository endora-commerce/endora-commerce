---
"@endora-commerce/contracts": patch
"@endora-commerce/platform": patch
"@endora-commerce/mod-i18n": patch
---

`ModuleInstalledEvent` and `ModuleHardUninstalledEvent` now carry the optional Redis,
Command Bus, sales-channel resolution, and post-operation module-location capabilities
that `ModuleLifecycleOrchestrator` supplies. Lifecycle participants can therefore publish
cache invalidations, run audited Commands, resolve channel-scoped overrides, and discover
overlay override files without constructing a second container.

`_i18n`'s `lifecycleParticipant.onModuleInstalled` (called by `module:install`) now runs the
same post-bundle reconciliation as `i18n:reload`: it applies the module's `renames.json`
through audited `i18n.translation_override.renamed` Commands, re-derives override statuses
(`base_changed`, `incompatible`, `orphaned`), and publishes a snapshot reset on
`b2b:_i18n:translations-changed`. `onModuleHardUninstalled` likewise re-derives statuses and
publishes the snapshot reset.
