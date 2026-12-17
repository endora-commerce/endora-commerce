---
'@endora-commerce/platform': patch
---

Issue #2483 — `install` of a module that is already installed (the refresh `module:install --all` runs on `endora upgrade --finish`) now publishes the module state change after its settings and lifecycle participants are refreshed, as a first install does. Running backends drop every in-process cache registered for a module state change — the `_i18n` translation snapshots among them — and serve the rows the refresh wrote without a restart. The registration row is untouched and no audit-log entry is written; a refresh that fails publishes nothing.
