---
"@endora-commerce/contracts": minor
---

`CategoryNode` / `categoryNodeSchema` gain the optional `formerSlugs`: the slugs the 0.117.0 upgrade replaced, for a category the storefront served at them. New export `categoryHasSlug(category, slug)`: whether a stored slug names the category, by its `slug` or by a former one. Use it wherever you look a category up by a slug saved before the upgrade (#3087).
