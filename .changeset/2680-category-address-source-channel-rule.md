---
'@endora-commerce/mod-catalog': minor
'@endora-commerce/mod-url-redirects': patch
---

The `category` address source that `catalog` contributes to `url_redirects` follows the sales-channel category rule: a channel with category assignments shows a category only when it and every one of its ancestors are assigned there, and a channel with none shows every category. A category a channel does not show has no address there.

- `@endora-commerce/mod-catalog`: `compileAddresses`, `visibleAddress`, `addressesOf` and `listAddresses` answer a category only on the channels that show it, and `classifyPaths` no longer answers `live` for the path of a category the channel does not show, so a manual rule from that path is served while the storefront answers `404` for the category. A category that a channel stops showing, or shows again, has not moved: no automatic redirect is recorded for it. The source now also names `sales_channels.membership_changed`. Its `changedIds` answers `'*'`, the whole type, for a category's membership change and for `category.deleted.v1`, because either can switch the channel between showing every category and showing only the assigned ones. It answers `[]` for another member type's membership change. `classifyCategoryPaths` takes an optional `scope`, as `listCategoryStorefrontPaths` does.
- `@endora-commerce/mod-url-redirects`: a membership change that an address source names asks for the reconcile of that source's type, and compiles only the channel the change names, as any membership change does, rather than every channel.
