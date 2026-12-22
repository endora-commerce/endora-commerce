---
'@endora-commerce/mod-catalog': patch
'@endora-commerce/mod-cms': patch
'@endora-commerce/mod-blog': patch
---

`catalog`, `cms` and `blog` contribute their storefront addresses to `url_redirects`' `urlAddressSourceRegistry`, so a redirect rule can name a product, a CMS page, a blog post or a blog category as its target and follow it when its address changes.

- `@endora-commerce/mod-catalog`: the `product` source. It answers a product's address per channel and language, whether anonymous visitors may see it, and, for one signed-in customer, the address when that customer may open the product page. It recompiles on `product.created.v1`, `product.updated.v1`, `product.archived.v1` and `product.deleted.v1`.
- `@endora-commerce/mod-cms`: the `cms_page` source, for published pages per channel and served language. It recompiles on `cms.content_changed.v1`.
- `@endora-commerce/mod-blog`: the `blog_post` and `blog_category` sources, under the channel's blog address prefix, with former keys from `blog_url_redirects`.

Each registration is a contribution made at boot, so a module works the same with `url_redirects` switched off.
