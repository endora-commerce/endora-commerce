---
"@endora-commerce/mod-dictionaries": patch
---

An empty countries, currencies or languages tab no longer asks a role holding `dictionary.read` alone to add the first entry, since it has no Add: it says that a role managing the dictionary registry can add them. A role holding `dictionary.write` sees the same text and Add as before (issue #3238).
