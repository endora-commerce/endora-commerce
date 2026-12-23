---
'@endora-commerce/contracts': minor
'@endora-commerce/mod-catalog': minor
'@endora-commerce/mod-sales-channels': minor
---

The category editor's *Sales channels* section sits after the editor's Save row and says more about what a channel shows (issue #2680).

- `@endora-commerce/contracts`: a new admin zone, `category.editor.immediate`, for the category editor's sections that write at once, after its Save row. Its props are `CategoryEditorImmediateZoneProps`: the category editor's props without `saveSession`, which such a section never joins. `categoryChannelVisibilityEntrySchema` gains `assignedCategoryCount`, the number of categories assigned to the channel.
- `@endora-commerce/mod-catalog`: the category editor renders `category.editor.immediate` after the main image, outside what Save covers, with `openCategory`. `GET /api/v1/admin/catalog/categories/:id/channel-visibility` answers `assignedCategoryCount` for every channel.
- `@endora-commerce/mod-sales-channels`: the category editor's channel membership is contributed to `category.editor.immediate` instead of `category.editor.after`, under an `h3`. Removing a channel's only assigned category asks first, naming the channel, because the channel then shows every category again; the question also opens when that count is unknown. The section's description adds that removing a category from a channel hides its subcategories there, and a line names the channels the category is not shown on. Each *Remove* button is named by its channel ("Remove from retail"), on the product editor too. `EntityChannelMembership` gains the optional `confirmRemove` and `headingLevel` props.
