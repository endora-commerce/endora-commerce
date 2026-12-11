---
"@endora-commerce/admin-shell": patch
---

A sidebar entry contributed by `_i18n` is labelled from the `core` namespace, where that module's bundle is served, instead of rendering as a missing key (`specs/206-module-translation-overrides/`, WP-4). Every other module's entry is labelled from its own id, as before.
