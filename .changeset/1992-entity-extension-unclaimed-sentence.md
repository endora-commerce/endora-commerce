---
"@endora-commerce/mod-i18n": patch
---

`ENTITY_EXTENSION_UNCLAIMED` is answered in the caller's language: the English and Polish sentences no longer carry a `{path}` placeholder, which the error envelope could not fill from the refusal's array `details`, so a Polish caller used to read the thrower's English. The unclaimed includes are still named in `details` (issue #1992).
