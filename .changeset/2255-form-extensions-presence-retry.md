---
"@endora-commerce/admin-shell": patch
"@endora-commerce/admin-kit": patch
"@endora-commerce/platform": patch
"@endora-commerce/mod-i18n": patch
---

The Form extensions presence-unreadable warning and the Modules degraded note gain a Retry button that calls `useModulePresence().refresh()`, disabled while the refresh runs. `ModulePresenceProvider.refresh` collapses a double-click to one in-flight fetch. New `platform.formExtensions.retry` and `platform.modules.retry` strings ship in English and Polish; the Modules warning icon is `aria-hidden`.
