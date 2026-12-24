---
"@endora-commerce/mod-seo": patch
"@endora-commerce/mod-import-export": patch
---

- `@endora-commerce/mod-seo`: a conflict link under **Recent imports** opens the SEO editor in the conflict's language (`/seo?entityType=…&entityId=…&language=…`). A missing or malformed language keeps the editor's default, `en-US`. Every click on such a link moves to the editor again, the same link twice and another language of the same page included. The module page says so, in English and Polish.
- `@endora-commerce/mod-import-export`: on the products import, the refused cells of a check are titled in the future tense in Polish; after the import, in the past tense as before. The English title is unchanged.
