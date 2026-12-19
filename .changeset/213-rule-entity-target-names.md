---
'@endora-commerce/contracts': minor
'@endora-commerce/mod-url-redirects': minor
'@endora-commerce/mod-catalog': patch
'@endora-commerce/mod-cms': patch
'@endora-commerce/mod-blog': patch
---

The URL redirects rule list and the single rule read name an entity target — a product, a CMS page, a blog post or a blog category — for an administrator who may see it.

- `@endora-commerce/contracts`: `UrlAddressSource` gains the optional `labels(ids, viewer, languageCode)`, answering the entities' names (never an address) for the ids the administrator may see under the owner's own admin read rule, the same rule as `visibleToAdmin`. `parseUrlAddressSource` refuses a `labels` that is not a method. Additive: a source without it keeps working, and its type has no `targetLabel`.
- `@endora-commerce/mod-url-redirects`: `targetLabel` on a row of `GET /api/v1/admin/url-redirects/rules` (rule rows and read-only former-key rows) and on `GET /rules/:id` is the entity's name from its owner, asked once per entity type on a page (in chunks of at most 100 ids). The language asked for is the rule's language for a single read, and the list's `languageCode` filter for a page; otherwise the default language of the channel, else of the system-default channel. It is absent when the owner is switched off, its source supplies no names, or the entity is hidden from the caller or missing. `resolvedTarget` is unchanged. In the admin, the rule list shows the name above the target's address, and the rule form shows a stored blog post or category in its search picker by that name rather than empty.
- `@endora-commerce/mod-catalog`: the `product` source names a product by its Global name, and answers a product visible, named or resolved from its SKU only to an administrator with `catalog:read` who sees it under the product visibility rules.
- `@endora-commerce/mod-cms`: the `cms_page` source names a page in the language asked for (else its own name), and answers a page visible, named or resolved from its slug only to an administrator with `cms.read`. The module now declares `admin_roles` in its dependencies, whose `permissionService` answers that; `admin_roles` cannot be switched off.
- `@endora-commerce/mod-blog`: the `blog_post` and `blog_category` sources name an entity in the language asked for (else a name it has, else its slug), and answer it visible, named or resolved from its slug only to an administrator with `blog.read`.

Since the three sources answer `visibleToAdmin` and `resolveKeys` by those permissions, a URL redirects import naming a product, a CMS page or a blog entity by id or business key is refused, as for an entity that does not exist, for an administrator without the owner's read permission; and the export leaves out, for that administrator, the rules and kept former keys pointing at such a target.
