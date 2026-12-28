---
'@endora-commerce/mod-organizations': patch
---

The command palette actions *Organizations* (`open-organizations`) and *Moderation queue* (`open-moderation-queue`) now name both codes that open the Organizations list, `customers:read` and `customers:manage`, either of which offers them (#3603). A role holding only `customers:manage` finds both entries in the palette, as it finds the list in the sidebar.
