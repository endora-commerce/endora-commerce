---
'@endora-commerce/mod-catalog': minor
---

`catalog` contributes a `category` address source to `url_redirects`' `urlAddressSourceRegistry`, beside the `product` source. A redirect rule can name a category as its target, and a category whose URL key changes leaves an automatic redirect from its old address.

- The source answers a category's effective address per sales channel and language through spec 214's category path functions. It answers on every channel, whether or not the category is assigned to it, and every address is public. An inactive category, one under an inactive parent and a deleted one have no address.
- It tracks moves (`tracksMoves: true`) with `addressesOf(ids, { includeDependents })` and `listAddresses(channelId, cursor, limit)`. Both answer one address per category, channel and language. `includeDependents` adds the category's live descendants, and `listAddresses` pages by category id and always answers whole categories.
- It recompiles and reconciles on `category.updated.v1`, `category.url_keys.updated.v1`, `category.created.v1` and `category.deleted.v1`. `changedIds` answers the category the event names.
- `classifyPaths` answers `live` for every current key of a category at the channel and language, whether it is the effective key, the Channel key or the Global key, and never `former`. `formerAddresses` is empty.
- An administrator sees categories as on the admin category list: every live category, with `catalog:read`. `visibleToAdmin`, `resolveKeys` (a slug path such as `tools/drills`, or a bare Global key) and `labels` (the category's name in the language asked for, else its slug) apply that rule.

The registration is a contribution made at boot, so `catalog` works the same with `url_redirects` switched off.
