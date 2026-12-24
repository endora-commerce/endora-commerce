---
'@endora-commerce/mod-seo': minor
---

The sitemap leaves out the language versions a page's directives exclude.

`@endora-commerce/mod-seo`:

- A language version of a product, category or CMS page whose own robots directive is `noindex` there, or whose canonical override is in force there, is no longer listed in the channel's sitemap, and is not named as an alternate or as `x-default` of the page's other versions. The other versions stay listed. It applies to every sitemap source that declares a `seoEntityType`, whichever module registered it; a source without one is listed as before. The CMS page chosen as home is listed only as the home page, where its directives have no effect.
- The answer is the one the storefront directives read and the admin status give, evaluated once per rendered part: one query for the part's override rows that hold a directive — the only cost of a part where none does, which renders byte for byte as before — then one owner read per target type, one `entitiesAtPaths` call per answering source and one `redirectSources` call.
- A directive change (`seo.page_directives.changed`) marks the written page and every page naming it at the present sitemap sources of their type, on the event's channels, so their parts are rendered again within the sitemap's entity bound (2 minutes). A change of a canonical target's own address or availability is reported for the target only; the pages naming it follow at the next full build or the 6-hour refresh.
- Switching `seo` off still serves no sitemap; once it is on, the stored directives apply again.
