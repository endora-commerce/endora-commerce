---
"@endora-commerce/cli": patch
"@endora-commerce/mod-cms": patch
---

`check:block-renderers` reports `raw-html` in a module package's admin layer and e-mail layer as well as its storefront layer: an editor component that draws a block on the CMS or e-mail canvas, and an e-mail layer, inject HTML only through `sanitizeRichHtml` or `sanitizeEmailHtml` in the same expression, so a canvas shows what the published page or the sent e-mail carries. The `mod-cms` page-builder guide's table of findings says so.
