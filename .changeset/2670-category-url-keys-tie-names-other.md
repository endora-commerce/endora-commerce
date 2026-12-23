---
'@endora-commerce/contracts': minor
'@endora-commerce/mod-catalog': minor
---

Issue #2670 — when the upgrade could not tell which of two categories the storefront showed at a shared address, the category panel now names the other category.

- **`@endora-commerce/mod-catalog`**: the upgrade record `category_upgrade_slug_renames` gains `tie_category_id`, the other category of a tie, written by the upgrade migration (`null` when there was no tie). The category panel's tie warning names that category, and a link opens it in the panel. Once that category has been deleted, the warning says so and has no link. The new labels are in English and Polish.
- **`@endora-commerce/contracts`**: each `upgradeRenames` entry of `GET …/categories/:id/url-keys` gains the optional `tieWith`: the other category's id, and its names and Global key while it exists (`null` once it is deleted). `tieWith` is `null` when the rename was no tie. A response without the field still parses.
