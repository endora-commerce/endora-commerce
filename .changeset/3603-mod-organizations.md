---
'@endora-commerce/mod-organizations': patch
---

The command palette action *Organizations* (`open-organizations`) now names both codes that open the screen, `customers:read` and `customers:manage`, either of which offers it (#3603). A role holding only `customers:manage` finds the entry in the palette again, as it finds it in the sidebar.
