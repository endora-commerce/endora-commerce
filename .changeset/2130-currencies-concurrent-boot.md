---
'@endora-commerce/mod-currencies': patch
---

**`CurrencySeedService.ensureSeeded` is safe when the API and the worker boot together on a fresh database** (issue #2130). Both processes seed the catalogue currencies at boot. Each read the same codes as missing and inserted them, and the slower one failed on `currencies_pkey`. The missing codes now go in one statement, in code order, with `on conflict ("code") do nothing`, the same shape as the `languages` seed. The returned count is what this call inserted. An existing currency is still never touched.
