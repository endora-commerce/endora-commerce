---
"@endora-commerce/mod-dictionaries": patch
---

The dictionary registry and by-code lookups now label entries for a bare language code such as
`pl` through the active language it prefixes, such as `pl-PL`, so `GET /api/v1/dictionary?locale=pl`
returns `Polska` instead of falling back to `Poland`. When several active languages share the
prefix, the default language is used first, then the lowest sort order, then the lowest code. An
active language whose code is exactly the bare code still wins, and full locale codes and codes
matching no language resolve as before.
