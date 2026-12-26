---
'@endora-commerce/mod-dictionaries': minor
'@endora-commerce/admin-shell': patch
---

Dictionaries have a read permission, `dictionary.read` ("View dictionary registry"), issue #3238. Every admin `GET` under `/api/v1/admin/dictionary/` (countries, currencies, languages, translations and the orphan report) answers a role holding `dictionary.read` or `dictionary.write`; every write and the cache invalidation stay on `dictionary.write` and answer `403` to a role holding only `dictionary.read`. The `/dictionary` and dictionary audit routes and sidebar entries accept either code, and a role without `dictionary.write` sees every entry read-only: no Add, no reordering, a row menu with View only, no Save, no translation or country-link changes, and no Invalidate cache. The two command palette actions stay on `dictionary.write`. No existing role is changed: an operator adds the code to a role on Access → Roles. `DictionaryAdminRoutesDeps` gains `requireAdminAny`.

`@endora-commerce/admin-shell`: a comment naming the codes that open `/dictionary` now says either code opens it.
