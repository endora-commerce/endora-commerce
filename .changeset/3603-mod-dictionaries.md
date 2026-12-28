---
'@endora-commerce/mod-dictionaries': patch
---

The two command palette actions, *Dictionary* (`open-dictionary`) and *Dictionary audit* (`open-dictionary-audit`), now name `dictionary.read` and `dictionary.write`, either of which offers them (#3603). A role with read-only access finds both screens in the palette, as it finds them in the sidebar. Saving and invalidating the cache still need `dictionary.write`.
