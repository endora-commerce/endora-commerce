---
"@endora-commerce/contracts": patch
"@endora-commerce/platform": patch
"@endora-commerce/mod-i18n": patch
---

`ModuleInstalledEvent` and `ModuleHardUninstalledEvent` now carry optional `redis` and
`auditLog` handles, which `ModuleLifecycleOrchestrator` supplies so lifecycle participants
running without a DI container can publish cache invalidations and run audited Commands.

`_i18n`'s `lifecycleParticipant.onModuleInstalled` (called by `module:install`) now runs the
same post-bundle reconciliation as `i18n:reload`: it applies the module's `renames.json`
through audited `i18n.translation_override.renamed` Commands, re-derives override statuses
(`base_changed`, `incompatible`, `orphaned`), and publishes a snapshot reset on
`b2b:_i18n:translations-changed`. `onModuleHardUninstalled` likewise re-derives statuses and
publishes the snapshot reset.
