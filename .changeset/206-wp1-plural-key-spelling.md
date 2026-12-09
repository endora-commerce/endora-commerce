---
"@endora-commerce/mod-carts": patch
"@endora-commerce/mod-product-feeds": patch
"@endora-commerce/mod-related-payers": patch
"@endora-commerce/mod-pwa": patch
---

Translation keys follow the one plural-group spelling, `<key>.<CLDR category>` with a required
`<key>.other` (`specs/206-module-translation-overrides/`, WP-1). An overlay that overrides one of
these keys must rename it too:

- `mod-carts`: `minicart.item_count_one` / `_other` → `minicart.item_count.one` / `.other`.
- `mod-product-feeds`: `builder.needsAttention` → `builder.needsAttention.other`; the template
  builder's attention bar reads the new key.
- `mod-related-payers`: `enums.addressScope.one` → `enums.addressScope.single`.
- `mod-pwa`: `push.queued`, which nothing read, is removed; `push.queued.one` … `.other` are
  unchanged.
