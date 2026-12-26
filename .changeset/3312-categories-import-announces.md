---
'@endora-commerce/mod-catalog': patch
'@endora-commerce/mod-import-export': patch
'@endora-commerce/mod-search': patch
'@endora-commerce/mod-seo': patch
'@endora-commerce/mod-price-lists': patch
---

A categories import that changes the name, parent, order or visibility of an existing category is now followed by the shop at once, as a save in the category editor is. Before, the category pages, the lists and the menus showed the old state for several minutes, and the search index kept it until the next full reindex. The import announces `category.updated.v1` once for each category that really changed; a file that repeats what the categories hold announces nothing. The search index, the price surface and the page directives answer the whole import once instead of once per category.
