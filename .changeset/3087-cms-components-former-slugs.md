---
"@endora-commerce/cms-components": patch
---

Category lists, category grids and the children of a parent category keep a category whose slug the upgrade replaced: the 0.117.0 upgrade replaces a category slug outside the key grammar (`Narzedzia`, `wiertarki.html`), and saved documents keep the old one. `CmsCategoryNode` gains the optional `formerSlugs`, and `filterCategories` matches it after `slug`. A storefront has to run this version of the package for it (#3087).
