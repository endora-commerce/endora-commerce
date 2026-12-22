---
'@endora-commerce/mod-sales-channels': minor
'@endora-commerce/mod-catalog': minor
'@endora-commerce/contracts': minor
---

The category editor shows and edits a category's sales channels, and says which storefronts show the category (issue #2680).

- `@endora-commerce/mod-sales-channels`: the category editor gains a *Sales channels* section, after the price display mode, for operators holding `sales_channels:read`; adding and removing a channel takes `catalog:write` and `sales_channels:write` and applies immediately. The section explains that a channel with no category assigned shows every category, and that a channel with at least one shows only the assigned categories whose parent categories are all assigned there too. Under an assigned channel where the category is still not shown, it names the parent categories that are not assigned there, root first, at most three by name followed by how many more, each linking to that category in the category tree. Adding a category to a channel that has no category assigned yet asks first, because every other category then disappears from that channel's storefront. The notes and the question need `catalog:read`; without it the list is shown without them. On the product editor and the category editor alike, adding or removing a channel is announced to screen readers, focus stays on the channel list, and the list stays in place while it reloads instead of showing the loading text. `EntityChannelMembership` accepts optional `description`, `rowNote` and `confirmAdd` props.
- `@endora-commerce/mod-catalog`: `GET /api/v1/admin/catalog/categories/:id/channel-visibility`, behind `catalog:read`, answers for every sales channel whether the category is assigned there, whether the channel has any category assignment, and which ancestors of an assigned category are not assigned there, root first. An unknown category answers `404`.
- `@endora-commerce/contracts`: `categoryChannelVisibilityResponseSchema`, with `categoryChannelVisibilitySchema`, `categoryChannelVisibilityEntrySchema` and `categoryChannelVisibilityAncestorSchema` and their types, describe that response.
